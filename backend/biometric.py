import base64
import atexit
import ctypes
import concurrent.futures
import json
import logging
import os
import platform
import queue
import socket
import sqlite3
import sys
import subprocess
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import Path

from . import database
from .rs9n_sdk import connect_tcpip, load_sdk_dll

DEVICE_IP = "192.168.1.224"
DEVICE_PORT = 5005
MACHINE_ID = 1
COMM_PASSWORD = 0
REQUIRED_DLL_NAMES = ("SBXPCDLL.dll", "SBPCCOMM.dll", "GEN_FONT.dll")
logger = logging.getLogger(__name__)
DRIVER_NAMES = (
    "SBXPCDLL.dll",
    "SBPCCOMM.dll",
    "GEN_FONT.dll",
    "SBXPC.ocx",
    "SBXPCDLL_API.h",
)

if getattr(sys, "frozen", False):
    DRIVER_DIR = Path(
        os.environ.get(
            "KASRATDESK_DRIVER_DIR",
            Path(sys._MEIPASS) / "backend" / "drivers",
        )
    )
else:
    DRIVER_DIR = Path(__file__).resolve().parent / "drivers"

BIOMETRIC_WORKER_TIMEOUT_SECONDS = 15
CONNECTION_TEST_WAIT_SECONDS = BIOMETRIC_WORKER_TIMEOUT_SECONDS + 2
EXPIRY_BATCH_SIZE = 20
BIOMETRIC_BUSY_MESSAGE = (
    "A biometric operation is already running — wait a few seconds and retry"
)
_BIOMETRIC_OPERATIONS = {
    "test_connection",
    "sync_device_time",
    "set_user_access",
    "disable_expired_users",
    "get_device_users",
    "backup_fingerprint_template",
    "restore_fingerprint_templates",
    "sync_attendance_logs",
    "delete_user_from_device",
}


class BiometricOperationBusy(RuntimeError):
    pass


class BiometricOperationTimeout(RuntimeError):
    pass


class BiometricWorkerError(RuntimeError):
    pass


_DLL_DIRECTORY = None
_SDK = None
_SDK_LOAD_ERROR = None
_OLEAUT32 = None
_DEBUG_LOGGER = None
_DEBUG_LOG_LOCK = threading.Lock()
_SDK_SESSION_LOCK = threading.RLock()
_BIOMETRIC_OPERATION_LOCK = threading.Lock()
_BIOMETRIC_NEXT = threading.Lock()
_CONNECTION_STATUS = {}
_CONNECTION_STATUS_LOCK = threading.Lock()
_ATTENDANCE_SYNC_EXECUTOR = concurrent.futures.ThreadPoolExecutor(
    max_workers=1,
    thread_name_prefix="KasratDesk attendance pull",
)
_ATTENDANCE_SYNC_JOBS = {}
_ATTENDANCE_SYNC_JOBS_LOCK = threading.Lock()
_BOOL = ctypes.c_int32
_LONG = ctypes.c_int32
_VT_EMPTY = 0
_VT_I2 = 2
_VT_I4 = 3
_VT_R4 = 4
_VT_R8 = 5
_VT_BSTR = 8
_VT_BOOL = 11
_VT_UI1 = 17
_VT_UI2 = 18
_VT_UI4 = 19
_VT_I8 = 20
_VT_UI8 = 21
_VT_ARRAY = 0x2000
_VT_BYREF = 0x4000
_SUPPORTED_ARRAY_TYPES = {
    _VT_I2: 2,
    _VT_I4: 4,
    _VT_R4: 4,
    _VT_R8: 8,
    _VT_UI1: 1,
    _VT_UI2: 2,
    _VT_UI4: 4,
    _VT_I8: 8,
    _VT_UI8: 8,
}


class _VariantData(ctypes.Union):
    _fields_ = [
        ("raw", ctypes.c_ubyte * 8),
        ("bstr", ctypes.c_void_p),
        ("array", ctypes.c_void_p),
    ]


class _Variant(ctypes.Structure):
    _fields_ = [
        ("vt", ctypes.c_ushort),
        ("reserved1", ctypes.c_ushort),
        ("reserved2", ctypes.c_ushort),
        ("reserved3", ctypes.c_ushort),
        ("value", _VariantData),
    ]


class _SafeArrayBound(ctypes.Structure):
    _fields_ = [("count", ctypes.c_ulong), ("lower_bound", _LONG)]


class _DataBlob(ctypes.Structure):
    _fields_ = [("size", ctypes.c_ulong), ("data", ctypes.POINTER(ctypes.c_ubyte))]


class _SdkWorker:
    def __init__(self):
        self._tasks = queue.Queue()
        self._lock = threading.Lock()
        self._ready = threading.Event()
        self._thread = None
        self._thread_id = None
        self._startup_error = None

    @property
    def thread_id(self):
        self._ensure_started()
        return self._thread_id

    def call(self, function, *args):
        self._ensure_started()
        if threading.get_ident() == self._thread_id:
            return function(*args)
        future = concurrent.futures.Future()
        self._tasks.put((future, function, args))
        return future.result()

    def shutdown(self):
        with self._lock:
            thread = self._thread
            if thread is None or not thread.is_alive():
                return
            self._tasks.put(None)
        if thread is not threading.current_thread():
            thread.join(timeout=5)

    def _ensure_started(self):
        with self._lock:
            if self._thread is None:
                self._ready.clear()
                self._thread = threading.Thread(
                    target=self._run,
                    name="KasratDesk Realtime SDK",
                    daemon=True,
                )
                self._thread.start()
            elif not self._thread.is_alive() and self._startup_error is None:
                raise RuntimeError("The Realtime SDK worker thread has stopped.")
        self._ready.wait()
        if self._startup_error is not None:
            raise RuntimeError("Could not initialize the Realtime SDK worker thread.") from self._startup_error

    def _run(self):
        self._thread_id = threading.get_ident()
        try:
            ole32 = ctypes.OleDLL("ole32")
            ole32.CoInitialize.argtypes = [ctypes.c_void_p]
            ole32.CoInitialize.restype = ctypes.c_long
            ole32.CoUninitialize.argtypes = []
            ole32.CoUninitialize.restype = None
            ole32.CoInitialize(None)
        except (AttributeError, OSError, TypeError) as error:
            self._startup_error = error
            self._ready.set()
            return
        self._ready.set()
        try:
            while True:
                task = self._tasks.get()
                if task is None:
                    break
                future, function, args = task
                try:
                    future.set_result(function(*args))
                except Exception as error:
                    future.set_exception(error)
        finally:
            ole32.CoUninitialize()


class _WorkerFunction:
    def __init__(self, worker, name):
        self._worker = worker
        self._name = name
        self._argtypes = None
        self._restype = None

    @property
    def argtypes(self):
        return self._argtypes

    @argtypes.setter
    def argtypes(self, value):
        self._worker.call(_set_sdk_function_attribute, self._name, "argtypes", value)
        self._argtypes = value

    @property
    def restype(self):
        return self._restype

    @restype.setter
    def restype(self, value):
        self._worker.call(_set_sdk_function_attribute, self._name, "restype", value)
        self._restype = value

    def __call__(self, *args):
        return self._worker.call(_call_sdk_function, self._name, args)


class _WorkerSDK:
    def __init__(self, worker):
        self._worker = worker

    def __getattr__(self, name):
        return _WorkerFunction(self._worker, name)


class _ConnectedSDK:
    def __init__(self, sdk, diagnostics):
        self._sdk = sdk
        self._diagnostics = diagnostics

    def __getattr__(self, name):
        return getattr(self._sdk, name)


_SDK_WORKER = _SdkWorker()
_WORKER_SDK = _WorkerSDK(_SDK_WORKER)
atexit.register(_SDK_WORKER.shutdown)


def _set_sdk_function_attribute(name, attribute, value):
    setattr(getattr(_SDK, name), attribute, value)


def _call_sdk_function(name, args):
    return getattr(_SDK, name)(*args)


def _integer_setting(value, default):
    if value is None:
        return default
    if isinstance(value, str):
        value = value.strip()
        if not value:
            return default
        return int(value, 10)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError("Expected an integer setting.")
    return value


def _get_debug_logger():
    global _DEBUG_LOGGER
    with _DEBUG_LOG_LOCK:
        if _DEBUG_LOGGER is None:
            app_data = Path(
                os.environ.get(
                    "LOCALAPPDATA",
                    Path.home() / "AppData" / "Local",
                )
            )
            log_path = app_data / "KasratDesk" / "biometric_debug.log"
            log_path.parent.mkdir(parents=True, exist_ok=True)
            debug_logger = logging.getLogger("kasratdesk.biometric_debug")
            debug_logger.setLevel(logging.INFO)
            debug_logger.propagate = False
            handler = logging.FileHandler(log_path, encoding="utf-8")
            handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
            debug_logger.addHandler(handler)
            _DEBUG_LOGGER = debug_logger
    return _DEBUG_LOGGER


def _worker_json_value(value):
    if isinstance(value, bytes):
        return {"__kasratdesk_bytes__": base64.b64encode(value).decode("ascii")}
    if isinstance(value, dict):
        return {key: _worker_json_value(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [_worker_json_value(item) for item in value]
    return value


def _worker_restore_json_value(value):
    if isinstance(value, dict):
        if set(value) == {"__kasratdesk_bytes__"}:
            return base64.b64decode(value["__kasratdesk_bytes__"])
        return {key: _worker_restore_json_value(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_worker_restore_json_value(item) for item in value]
    return value


def _invoke_biometric_worker(operation, arguments):
    if operation not in _BIOMETRIC_OPERATIONS:
        raise ValueError("Unsupported biometric worker operation.")
    if getattr(sys, "frozen", False):
        executable = Path(sys._MEIPASS) / "BiometricWorker.exe"
        if not executable.is_file():
            raise BiometricWorkerError(
                "The isolated biometric worker executable is missing."
            )
        command = [str(executable)]
        working_directory = str(Path(sys.executable).resolve().parent)
    else:
        command = [sys.executable, "-m", "backend.biometric_worker"]
        working_directory = str(Path(__file__).resolve().parent.parent)

    environment = os.environ.copy()
    environment["KASRATDESK_DRIVER_DIR"] = str(DRIVER_DIR.resolve())
    environment["KASRATDESK_DB_PATH"] = str(database.DB_PATH.resolve())
    payload = json.dumps(
        {
            "operation": operation,
            "arguments": _worker_json_value(arguments),
        },
        separators=(",", ":"),
    )
    try:
        completed = subprocess.run(
            command,
            input=payload,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=BIOMETRIC_WORKER_TIMEOUT_SECONDS,
            cwd=working_directory,
            env=environment,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            check=False,
        )
    except subprocess.TimeoutExpired as error:
        raise BiometricOperationTimeout(
            "Realtime biometric operation timed out after {} seconds; "
            "the terminal or SDK did not respond.".format(
                BIOMETRIC_WORKER_TIMEOUT_SECONDS
            )
        ) from error
    except OSError as error:
        raise BiometricWorkerError(
            "Could not start the isolated biometric worker: {}".format(error)
        ) from error

    if completed.returncode != 0:
        logger.error(
            "Biometric worker failed: operation=%s exit_code=%s stderr=%r",
            operation,
            completed.returncode,
            completed.stderr[-2000:],
        )
        raise BiometricWorkerError(
            "The isolated biometric worker failed (exit code {}).".format(
                completed.returncode
            )
        )
    try:
        response = json.loads(completed.stdout)
        return _worker_restore_json_value(response["result"])
    except (KeyError, TypeError, ValueError) as error:
        logger.error(
            "Biometric worker returned invalid output: operation=%s stdout=%r stderr=%r",
            operation,
            completed.stdout[-2000:],
            completed.stderr[-2000:],
        )
        raise BiometricWorkerError(
            "The isolated biometric worker returned an invalid response."
        ) from error


def _reserve_biometric_worker(operation):
    # Reserve the next turn for a manual test. Background work cannot jump
    # ahead of it, and the current worker can finish without this gate.
    wait = CONNECTION_TEST_WAIT_SECONDS if operation == "test_connection" else 0
    deadline = time.monotonic() + wait
    if not _BIOMETRIC_NEXT.acquire(timeout=wait):
        raise BiometricOperationBusy(BIOMETRIC_BUSY_MESSAGE)
    try:
        if not _BIOMETRIC_OPERATION_LOCK.acquire(timeout=max(0, deadline - time.monotonic())):
            raise BiometricOperationBusy(BIOMETRIC_BUSY_MESSAGE)
    finally:
        _BIOMETRIC_NEXT.release()


def run_biometric_operation(operation, **arguments):
    _reserve_biometric_worker(operation)
    try:
        result = _invoke_biometric_worker(operation, arguments)
        # The isolated SDK process has its own memory. Publish the actual
        # test result to the cache read by the desktop device list.
        if operation == "test_connection" and arguments.get("ip") and arguments.get("port"):
            _remember_connection(arguments["ip"], arguments["port"], result["connected"])
        return result
    finally:
        _BIOMETRIC_OPERATION_LOCK.release()


def _remember_connection(ip, port, connected):
    with _CONNECTION_STATUS_LOCK:
        _CONNECTION_STATUS[(str(ip), int(port))] = (
            bool(connected),
            datetime.now().astimezone().isoformat(),
        )


def cached_connection_status(ip, port):
    with _CONNECTION_STATUS_LOCK:
        return _CONNECTION_STATUS.get((str(ip), int(port)))


def _settings():
    with database.transaction() as connection:
        return database.get_settings(connection)


def get_device_config():
    settings = _settings()
    try:
        port = _integer_setting(settings.get("biometric_port"), DEVICE_PORT)
        machine_id = _integer_setting(settings.get("biometric_machine_id"), MACHINE_ID)
        password = _integer_setting(settings.get("biometric_comm_password"), COMM_PASSWORD)
    except (TypeError, ValueError) as error:
        raise ValueError("Biometric port, machine ID, and communication password must be whole numbers.") from error
    ip = str(settings.get("biometric_ip", DEVICE_IP)).strip()
    if not ip or not 1 <= port <= 65535 or machine_id < 0 or password < 0:
        raise ValueError("Biometric device settings are invalid.")
    return {
        "ip": ip,
        "port": port,
        "machine_id": machine_id,
        "password": password,
    }


def check_connectivity(ip=DEVICE_IP, port=DEVICE_PORT, timeout=0.5):
    try:
        with socket.create_connection((ip, int(port)), timeout=timeout):
            return True
    except (OSError, ValueError):
        return False


def _load_sdk_on_worker():
    global _DLL_DIRECTORY, _SDK, _SDK_LOAD_ERROR

    if platform.architecture()[0] != "32bit":
        raise RuntimeError("The Realtime SDK binaries are 32-bit; run KasratDesk with 32-bit Python.")
    if sys.platform != "win32":
        raise RuntimeError("The Realtime SDK is supported only on Windows.")
    missing = [name for name in REQUIRED_DLL_NAMES if not (DRIVER_DIR / name).is_file()]
    if missing:
        raise FileNotFoundError("Required Realtime SDK file(s) are missing: " + ", ".join(missing))
    if _SDK_LOAD_ERROR is not None:
        raise OSError("Could not load SBXPCDLL.dll: {}".format(_SDK_LOAD_ERROR))
    if _SDK is not None:
        return _SDK

    try:
        _DLL_DIRECTORY, _SDK = load_sdk_dll(DRIVER_DIR)
        required_exports = (
            "_ConnectTcpip",
            "_Disconnect",
            "_GetSerialNumber",
            "_EnableUser",
            "_EnableDevice",
            "_ReadAllUserID",
            "_GetAllUserID",
            "_ReadAllGLogData",
            "_GetAllGLogData",
            "_ReadGeneralLogData",
            "_GetGeneralLogData",
            "_DeleteEnrollData",
            "_GetUserName1",
            "_SetDeviceTime",
            "_GetEnrollData",
            "_SetEnrollData",
            "_GetLastError",
        )
        missing_exports = [name for name in required_exports if not hasattr(_SDK, name)]
        if missing_exports:
            raise RuntimeError(
                "SBXPCDLL.dll is missing required export(s): " + ", ".join(missing_exports)
            )
    except OSError as error:
        _SDK_LOAD_ERROR = error
        raise OSError("Could not load SBXPCDLL.dll and its dependencies: {}".format(error)) from error
    except RuntimeError as error:
        _SDK_LOAD_ERROR = error
        raise
    return _SDK


def _load_sdk():
    _SDK_WORKER.call(_load_sdk_on_worker)
    return _WORKER_SDK


def _function(sdk, name, argtypes, restype=_BOOL):
    function = getattr(sdk, name)
    function.argtypes = argtypes
    function.restype = restype
    return function


def _call_sdk_function_with_last_error(name, args):
    result = getattr(_SDK, name)(*args)
    return int(result), ctypes.get_last_error()


def _last_error_details(sdk, machine_id):
    error_code = _LONG()
    get_last_error = _function(
        sdk,
        "_GetLastError",
        [_LONG, ctypes.POINTER(_LONG)],
        _BOOL,
    )
    native_sdk = sdk._sdk if isinstance(sdk, _ConnectedSDK) else sdk
    if isinstance(native_sdk, _WorkerSDK):
        result, ctypes_last_error = _SDK_WORKER.call(
            _call_sdk_function_with_last_error,
            "_GetLastError",
            (machine_id, ctypes.byref(error_code)),
        )
    else:
        result = int(get_last_error(machine_id, ctypes.byref(error_code)))
        ctypes_last_error = ctypes.get_last_error()
    return result, error_code.value, ctypes_last_error


def _last_error(sdk, machine_id):
    result, error_code, _ctypes_last_error = _last_error_details(sdk, machine_id)
    return error_code if result else None


def _debug_connection(diagnostics):
    comm_key_state = "zero" if diagnostics["password"] == 0 else "non-zero"
    code_valid = "yes" if diagnostics["last_error_return"] else "no"
    _get_debug_logger().info(
        "process_id=%d thread_id=%s cwd=%r dll_path=%r dll_directory=%r path_contains_driver_dir=%s "
        "dll_loader=%r ip=%s port=%d machine_id=%d comm_key=%s "
        "_ConnectTcpip_return=%d _GetLastError_return=%d "
        "_GetLastError_code=%d _GetLastError_code_valid=%s ctypes_get_last_error=%d "
        "_GetSerialNumber_return=%s serial=%r",
        diagnostics["process_id"],
        diagnostics["thread_id"],
        diagnostics["cwd"],
        diagnostics["dll_path"],
        diagnostics["dll_directory"],
        diagnostics["path_contains_driver_dir"],
        diagnostics["dll_loader"],
        diagnostics["ip"],
        diagnostics["port"],
        diagnostics["machine_id"],
        comm_key_state,
        diagnostics["connect_return"],
        diagnostics["last_error_return"],
        diagnostics["last_error_out"],
        code_valid,
        diagnostics["ctypes_last_error"],
        diagnostics.get("serial_return", "not called"),
        diagnostics.get("serial_result", "not called"),
    )


def _connection_diagnostics(sdk, config, connect_return, last_error_result):
    last_error_return, last_error_out, ctypes_last_error = last_error_result
    driver_dir = str(DRIVER_DIR.resolve())
    path_entries = os.environ.get("PATH", "").split(os.pathsep)
    return {
        "thread_id": (
            _SDK_WORKER.thread_id
            if isinstance(sdk, _WorkerSDK)
            else threading.get_ident()
        ),
        "process_id": os.getpid(),
        "cwd": os.getcwd(),
        "dll_path": str((DRIVER_DIR / "SBXPCDLL.dll").resolve()),
        "dll_directory": driver_dir,
        "path_contains_driver_dir": any(
            os.path.normcase(entry.rstrip("\\/")) == os.path.normcase(driver_dir)
            for entry in path_entries
            if entry
        ),
        "dll_loader": "os.add_dll_directory + LoadLibraryExW(LOAD_WITH_ALTERED_SEARCH_PATH)",
        "ip": config["ip"],
        "port": int(config["port"]),
        "machine_id": int(config["machine_id"]),
        "password": int(config["password"]),
        "connect_return": int(connect_return),
        "last_error_return": int(last_error_return),
        "last_error_out": int(last_error_out),
        "ctypes_last_error": int(ctypes_last_error),
        "serial_return": "not called",
        "serial_result": "not called",
    }


def _get_serial_number(sdk, machine_id):
    serial_pointer = ctypes.c_void_p()
    get_serial_number = _function(
        sdk,
        "_GetSerialNumber",
        [_LONG, ctypes.POINTER(ctypes.c_void_p)],
        _BOOL,
    )
    serial_return = int(get_serial_number(machine_id, ctypes.byref(serial_pointer)))
    diagnostics = getattr(sdk, "_diagnostics", None)
    if not serial_return:
        try:
            error_result = _last_error_details(sdk, machine_id)
        finally:
            if serial_pointer.value:
                _oleaut32().SysFreeString(serial_pointer)
        if diagnostics is not None:
            diagnostics["serial_return"] = serial_return
            diagnostics["serial_result"] = "unavailable"
            (
                diagnostics["last_error_return"],
                diagnostics["last_error_out"],
                diagnostics["ctypes_last_error"],
            ) = error_result
            _debug_connection(diagnostics)
        message = "Realtime SDK could not read the terminal serial number."
        if error_result[0]:
            message += " SDK error code {}.".format(error_result[1])
        else:
            message += (
                " _GetLastError returned 0; numeric output code {} is unavailable; "
                "ctypes.get_last_error() {}."
            ).format(
                error_result[1],
                error_result[2],
            )
        raise ConnectionError(message)
    if not serial_pointer.value:
        if diagnostics is not None:
            diagnostics["serial_return"] = serial_return
            diagnostics["serial_result"] = ""
            _debug_connection(diagnostics)
        return ""
    try:
        oleaut = _oleaut32()
        serial = ctypes.wstring_at(
            serial_pointer.value,
            oleaut.SysStringLen(serial_pointer.value),
        )
        if diagnostics is not None:
            diagnostics["serial_return"] = serial_return
            diagnostics["serial_result"] = serial
            _debug_connection(diagnostics)
        return serial
    finally:
        _oleaut32().SysFreeString(serial_pointer)


def _device_config(ip=None, port=None):
    config = get_device_config()
    if ip is not None:
        config["ip"] = str(ip)
    if port is not None:
        try:
            config["port"] = _integer_setting(port, config["port"])
        except (TypeError, ValueError) as error:
            raise ValueError("Biometric port must be a whole number.") from error
    if not config["ip"] or not 1 <= config["port"] <= 65535:
        raise ValueError("Biometric device IP or port is invalid.")
    return config


def _read_all_user_ids(sdk, machine_id):
    read_users = _function(sdk, "_ReadAllUserID", [_LONG])
    if not read_users(machine_id):
        error_code = _last_error(sdk, machine_id)
        message = "Realtime SDK could not read enrolled user IDs."
        if error_code is not None:
            message += " SDK error code {}.".format(error_code)
        return None, message

    get_user = _function(
        sdk,
        "_GetAllUserID",
        [_LONG] + [ctypes.POINTER(_LONG)] * 5,
    )
    users = []
    while True:
        fields = [_LONG() for _ in range(5)]
        if not get_user(machine_id, *(ctypes.byref(field) for field in fields)):
            break
        enroll_number, enroll_machine_number, backup_number, privilege, enabled = (
            field.value for field in fields
        )
        users.append({
            "uid": enroll_number,
            "enroll_machine_number": enroll_machine_number,
            "backup_number": backup_number,
            "privilege": privilege,
            "enabled": bool(enabled),
        })
    return users, None


def _read_user_name(sdk, machine_id, user_id):
    get_user_name = _function(
        sdk,
        "_GetUserName1",
        [_LONG, _LONG, ctypes.POINTER(ctypes.c_void_p)],
    )
    name_pointer = ctypes.c_void_p()
    success = get_user_name(machine_id, user_id, ctypes.byref(name_pointer))
    if not success or not name_pointer.value:
        if name_pointer.value:
            _oleaut32().SysFreeString(name_pointer)
        return ""
    try:
        oleaut = _oleaut32()
        return ctypes.wstring_at(
            name_pointer.value,
            oleaut.SysStringLen(name_pointer.value),
        )
    finally:
        _oleaut32().SysFreeString(name_pointer)


def _oleaut32():
    global _OLEAUT32
    if _OLEAUT32 is None:
        library = ctypes.OleDLL("oleaut32")
        library.SysAllocString.argtypes = [ctypes.c_wchar_p]
        library.SysAllocString.restype = ctypes.c_void_p
        library.SysAllocStringLen.argtypes = [ctypes.c_wchar_p, ctypes.c_uint]
        library.SysAllocStringLen.restype = ctypes.c_void_p
        library.SysStringLen.argtypes = [ctypes.c_void_p]
        library.SysStringLen.restype = ctypes.c_uint
        library.SysFreeString.argtypes = [ctypes.c_void_p]
        library.SysFreeString.restype = None
        library.VariantInit.argtypes = [ctypes.POINTER(_Variant)]
        library.VariantInit.restype = None
        library.VariantClear.argtypes = [ctypes.POINTER(_Variant)]
        library.VariantClear.restype = ctypes.c_long
        library.SafeArrayGetDim.argtypes = [ctypes.c_void_p]
        library.SafeArrayGetDim.restype = ctypes.c_uint
        library.SafeArrayGetVartype.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_ushort)]
        library.SafeArrayGetVartype.restype = ctypes.c_long
        library.SafeArrayGetLBound.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.POINTER(_LONG),
        ]
        library.SafeArrayGetLBound.restype = ctypes.c_long
        library.SafeArrayGetUBound.argtypes = [
            ctypes.c_void_p,
            ctypes.c_uint,
            ctypes.POINTER(_LONG),
        ]
        library.SafeArrayGetUBound.restype = ctypes.c_long
        library.SafeArrayGetElemsize.argtypes = [ctypes.c_void_p]
        library.SafeArrayGetElemsize.restype = ctypes.c_uint
        library.SafeArrayAccessData.argtypes = [
            ctypes.c_void_p,
            ctypes.POINTER(ctypes.c_void_p),
        ]
        library.SafeArrayAccessData.restype = ctypes.c_long
        library.SafeArrayUnaccessData.argtypes = [ctypes.c_void_p]
        library.SafeArrayUnaccessData.restype = ctypes.c_long
        library.SafeArrayCreate.argtypes = [
            ctypes.c_ushort,
            ctypes.c_uint,
            ctypes.POINTER(_SafeArrayBound),
        ]
        library.SafeArrayCreate.restype = ctypes.c_void_p
        _OLEAUT32 = library
    return _OLEAUT32


def _variant_clear(variant):
    result = _oleaut32().VariantClear(ctypes.byref(variant))
    if result < 0:
        raise OSError("Could not release the SDK template VARIANT (HRESULT 0x{:08X}).".format(result & 0xFFFFFFFF))


def _variant_to_record(variant):
    value_type = int(variant.vt)
    if value_type & _VT_BYREF:
        raise ValueError("The SDK returned a by-reference template VARIANT that cannot be safely stored.")
    if value_type & _VT_ARRAY:
        base_type = value_type & 0x0FFF
        element_size = _SUPPORTED_ARRAY_TYPES.get(base_type)
        if element_size is None:
            raise ValueError(
                "The SDK returned an unsupported fingerprint array type (VARTYPE {}).".format(value_type)
            )
        array = variant.value.array
        if not array or _oleaut32().SafeArrayGetDim(array) != 1:
            raise ValueError("The SDK returned a fingerprint array with an unsupported shape.")
        stored_type = ctypes.c_ushort()
        result = _oleaut32().SafeArrayGetVartype(array, ctypes.byref(stored_type))
        if result < 0 or stored_type.value not in (0, base_type):
            raise ValueError("The SDK fingerprint array has inconsistent element types.")
        lower_bound = _LONG()
        upper_bound = _LONG()
        oleaut = _oleaut32()
        if oleaut.SafeArrayGetLBound(array, 1, ctypes.byref(lower_bound)) < 0:
            raise ValueError("Could not read the SDK fingerprint array bounds.")
        if oleaut.SafeArrayGetUBound(array, 1, ctypes.byref(upper_bound)) < 0:
            raise ValueError("Could not read the SDK fingerprint array bounds.")
        count = max(0, upper_bound.value - lower_bound.value + 1)
        actual_size = oleaut.SafeArrayGetElemsize(array)
        if actual_size != element_size or count * actual_size > 16 * 1024 * 1024:
            raise ValueError("The SDK fingerprint array size is invalid or too large.")
        data_pointer = ctypes.c_void_p()
        if oleaut.SafeArrayAccessData(array, ctypes.byref(data_pointer)) < 0:
            raise ValueError("Could not access the SDK fingerprint array.")
        try:
            data = ctypes.string_at(data_pointer, count * actual_size)
        finally:
            if oleaut.SafeArrayUnaccessData(array) < 0:
                raise OSError("Could not release the SDK fingerprint array.")
        return {
            "vartype": value_type,
            "lower_bound": lower_bound.value,
            "count": count,
            "data": base64.b64encode(data).decode("ascii"),
        }
    if value_type == _VT_BSTR:
        text_pointer = variant.value.bstr
        if not text_pointer:
            text = ""
        else:
            oleaut = _oleaut32()
            text = ctypes.wstring_at(text_pointer, oleaut.SysStringLen(text_pointer))
        return {"vartype": value_type, "text": text}
    if value_type in (_VT_I2, _VT_I4, _VT_R4, _VT_R8, _VT_BOOL, _VT_UI1, _VT_UI2, _VT_UI4, _VT_I8, _VT_UI8):
        return {"vartype": value_type, "raw": bytes(variant.value.raw).hex()}
    raise ValueError("The SDK returned an unsupported fingerprint VARIANT type (VARTYPE {}).".format(value_type))


def _variant_from_record(record):
    oleaut = _oleaut32()
    variant = _Variant()
    oleaut.VariantInit(ctypes.byref(variant))
    value_type = int(record["vartype"])
    if value_type & _VT_ARRAY:
        base_type = value_type & 0x0FFF
        element_size = _SUPPORTED_ARRAY_TYPES.get(base_type)
        raw_data = base64.b64decode(record["data"], validate=True)
        count = int(record["count"])
        if (
            element_size is None
            or count < 0
            or count * element_size != len(raw_data)
            or len(raw_data) > 16 * 1024 * 1024
        ):
            raise ValueError("Stored fingerprint array data is invalid.")
        bound = _SafeArrayBound(count, int(record["lower_bound"]))
        array = oleaut.SafeArrayCreate(base_type, 1, ctypes.byref(bound))
        if not array:
            raise MemoryError("Could not allocate a fingerprint template array.")
        variant.vt = value_type
        variant.value.array = array
        data_pointer = ctypes.c_void_p()
        if oleaut.SafeArrayAccessData(array, ctypes.byref(data_pointer)) < 0:
            _variant_clear(variant)
            raise OSError("Could not access a fingerprint template array.")
        try:
            if raw_data:
                ctypes.memmove(data_pointer, raw_data, len(raw_data))
        finally:
            if oleaut.SafeArrayUnaccessData(array) < 0:
                _variant_clear(variant)
                raise OSError("Could not release a fingerprint template array.")
        return variant
    if value_type == _VT_BSTR:
        text = str(record["text"])
        pointer = oleaut.SysAllocStringLen(text, len(text))
        if not pointer:
            raise MemoryError("Could not allocate the fingerprint template string.")
        variant.vt = _VT_BSTR
        variant.value.bstr = pointer
        return variant
    if value_type in (_VT_I2, _VT_I4, _VT_R4, _VT_R8, _VT_BOOL, _VT_UI1, _VT_UI2, _VT_UI4, _VT_I8, _VT_UI8):
        raw_data = bytes.fromhex(record["raw"])
        if len(raw_data) != 8:
            raise ValueError("Stored fingerprint scalar data is invalid.")
        variant.vt = value_type
        for index, value in enumerate(raw_data):
            variant.value.raw[index] = value
        return variant
    raise ValueError("Stored fingerprint VARIANT type {} is not supported.".format(value_type))


def _protect_template_records(records):
    raw_data = json.dumps(records, separators=(",", ":"), ensure_ascii=True).encode("utf-8")
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    crypt32.CryptProtectData.argtypes = [
        ctypes.POINTER(_DataBlob),
        ctypes.c_wchar_p,
        ctypes.POINTER(_DataBlob),
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(_DataBlob),
    ]
    crypt32.CryptProtectData.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    source_buffer = (ctypes.c_ubyte * len(raw_data)).from_buffer_copy(raw_data)
    source = _DataBlob(len(raw_data), ctypes.cast(source_buffer, ctypes.POINTER(ctypes.c_ubyte)))
    output = _DataBlob()
    if not crypt32.CryptProtectData(
        ctypes.byref(source),
        "KasratDesk biometric template",
        None,
        None,
        None,
        0x1,
        ctypes.byref(output),
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return ctypes.string_at(output.data, output.size)
    finally:
        kernel32.LocalFree(output.data)


def _unprotect_template_records(encrypted_data):
    crypt32 = ctypes.WinDLL("crypt32", use_last_error=True)
    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    crypt32.CryptUnprotectData.argtypes = [
        ctypes.POINTER(_DataBlob),
        ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(_DataBlob),
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_ulong,
        ctypes.POINTER(_DataBlob),
    ]
    crypt32.CryptUnprotectData.restype = ctypes.c_int
    kernel32.LocalFree.argtypes = [ctypes.c_void_p]
    kernel32.LocalFree.restype = ctypes.c_void_p
    source_buffer = (ctypes.c_ubyte * len(encrypted_data)).from_buffer_copy(encrypted_data)
    source = _DataBlob(
        len(encrypted_data),
        ctypes.cast(source_buffer, ctypes.POINTER(ctypes.c_ubyte)),
    )
    description = ctypes.c_void_p()
    output = _DataBlob()
    if not crypt32.CryptUnprotectData(
        ctypes.byref(source),
        ctypes.byref(description),
        None,
        None,
        None,
        0x1,
        ctypes.byref(output),
    ):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        return json.loads(ctypes.string_at(output.data, output.size).decode("utf-8"))
    finally:
        if description:
            kernel32.LocalFree(description)
        kernel32.LocalFree(output.data)


@contextmanager
def _connected_sdk(config):
    with _SDK_SESSION_LOCK:
        sdk = _load_sdk()
        oleaut = _oleaut32()
        if isinstance(sdk, _WorkerSDK):
            connect_return = _SDK_WORKER.call(
                connect_tcpip,
                _SDK,
                oleaut,
                config["machine_id"],
                config["ip"],
                config["port"],
                config["password"],
            )
        else:
            connect_return = connect_tcpip(
                sdk,
                oleaut,
                config["machine_id"],
                config["ip"],
                config["port"],
                config["password"],
            )

        if connect_return == 0:
            last_error_result = _last_error_details(sdk, int(config["machine_id"]))
            tcp_reachable = check_connectivity(config["ip"], config["port"])
            _remember_connection(config["ip"], config["port"], tcp_reachable)
            diagnostics = _connection_diagnostics(
                sdk,
                config,
                connect_return,
                last_error_result,
            )
            diagnostics["serial_result"] = "not called (connect failed)"
            _debug_connection(diagnostics)
            last_error_return, error_code, ctypes_last_error = last_error_result
            if last_error_return:
                error_details = "numeric code {}".format(error_code)
            else:
                error_details = (
                    "numeric output code {} is unavailable because _GetLastError returned 0; "
                    "ctypes.get_last_error() {}".format(error_code, ctypes_last_error)
                )
            tcp_details = "reachable" if tcp_reachable else "unreachable"
            message = (
                "Realtime SDK _ConnectTcpip returned 0 for {}:{} (Machine ID {}). "
                "_GetLastError returned {}; {}. Post-failure TCP check: {}."
            ).format(
                config["ip"],
                config["port"],
                config["machine_id"],
                last_error_return,
                error_details,
                tcp_details,
            )
            logger.warning(message)
            raise ConnectionError(message)

        _remember_connection(config["ip"], config["port"], True)
        try:
            last_error_result = _last_error_details(sdk, int(config["machine_id"]))
            diagnostics = _connection_diagnostics(
                sdk,
                config,
                connect_return,
                last_error_result,
            )
            _debug_connection(diagnostics)
            yield _ConnectedSDK(sdk, diagnostics)
        finally:
            disconnect = _function(sdk, "_Disconnect", [_LONG], None)
            disconnect(int(config["machine_id"]))


def driver_status():
    found = [name for name in DRIVER_NAMES if (DRIVER_DIR / name).is_file()]
    if platform.architecture()[0] != "32bit":
        return {
            "ready": False,
            "message": "Live fingerprint sync requires 32-bit Python; the Realtime SDK binaries are 32-bit (x86).",
            "drivers": found,
        }
    missing = [name for name in REQUIRED_DLL_NAMES if name not in found]
    if missing:
        message = (
            "Live fingerprint sync requires {} in backend/drivers/.".format(
                ", ".join(missing)
            )
        )
        if "SBXPC.ocx" in found:
            message += " SBXPC.ocx uses the same SDK DLL dependencies and is not an independent fallback."
        return {"ready": False, "message": message, "drivers": found}
    return {
        "ready": True,
        "message": "Realtime SDK files are available; use Test Connection to verify the terminal.",
        "drivers": found,
    }


def device_status(ip=DEVICE_IP, port=DEVICE_PORT):
    status = cached_connection_status(ip, port)
    return {
        "connected": status[0] if status else None,
        **driver_status(),
    }


def test_connection(ip=None, port=None):
    try:
        config = _device_config(ip, port)
    except (TypeError, ValueError) as error:
        return {"connected": False, "message": str(error)}
    try:
        with _connected_sdk(config) as sdk:
            serial_number = _get_serial_number(sdk, config["machine_id"])
    except (ConnectionError, FileNotFoundError, OSError, RuntimeError, ValueError) as error:
        return {"connected": False, "message": str(error)}
    return {
        "connected": True,
        "message": "Realtime SDK connection succeeded.",
        "serial_number": serial_number,
    }


def sync_device_time(ip=None, port=None):
    try:
        config = _device_config(ip, port)
    except (TypeError, ValueError) as error:
        return {"ok": False, "message": str(error)}
    try:
        with _connected_sdk(config) as sdk:
            set_time = _function(sdk, "_SetDeviceTime", [_LONG])
            if not set_time(config["machine_id"]):
                code = _last_error(sdk, config["machine_id"])
                message = "Realtime SDK could not set the terminal clock."
                if code is not None:
                    message += " SDK error code {}.".format(code)
                return {"ok": False, "message": message}
    except (ConnectionError, FileNotFoundError, OSError, RuntimeError, ValueError) as error:
        return {"ok": False, "message": str(error)}
    return {"ok": True, "message": "Terminal clock synchronized with this PC."}


def set_user_access(biometric_user_id, enabled):
    try:
        user_id = int(biometric_user_id)
    except (TypeError, ValueError):
        return {"ok": False, "message": "The biometric user ID is invalid."}
    if user_id < 1:
        return {"ok": False, "message": "The biometric user ID is invalid."}

    try:
        config = _device_config()
    except (TypeError, ValueError) as error:
        return {"ok": False, "message": str(error)}
    try:
        with _connected_sdk(config) as sdk:
            users, error_message = _read_all_user_ids(sdk, config["machine_id"])
            if users is None:
                return {"ok": False, "message": error_message}
            entries = [
                user for user in users
                if user["uid"] == user_id
            ]
            if not entries:
                return {
                    "ok": False,
                    "message": "Biometric user ID {} was not found on the terminal.".format(user_id),
                }
            enable_user = _function(
                sdk,
                "_EnableUser",
                [_LONG, _LONG, _LONG, _LONG, _BOOL],
            )
            seen = set()
            for entry in entries:
                key = (entry["enroll_machine_number"], entry["backup_number"])
                if key in seen:
                    continue
                seen.add(key)
                succeeded = enable_user(
                    config["machine_id"],
                    user_id,
                    entry["enroll_machine_number"],
                    entry["backup_number"],
                    bool(enabled),
                )
                if not succeeded:
                    code = _last_error(sdk, config["machine_id"])
                    message = "Realtime SDK could not {} user {}.".format(
                        "enable" if enabled else "disable",
                        user_id,
                    )
                    if code is not None:
                        message += " SDK error code {}.".format(code)
                    return {"ok": False, "message": message}
    except (ConnectionError, FileNotFoundError, OSError, RuntimeError, ValueError) as error:
        return {"ok": False, "message": str(error)}
    return {
        "ok": True,
        "message": "Biometric user {} is {}.".format(
            user_id,
            "enabled" if enabled else "disabled",
        ),
    }


def disable_expired_users(biometric_user_ids):
    """Reconcile expired memberships against enabled slots in one SDK session."""
    try:
        config = _device_config()
        with _connected_sdk(config) as sdk:
            machine = config["machine_id"]
            entries, error = _read_all_user_ids(sdk, machine)
            if entries is None:
                return {"ok": False, "message": error}
            # A membership may have been renewed while waiting for the reader.
            eligible = set(biometric_user_ids) & database.expired_blocked_uids()
            slots = {}
            for entry in entries:
                uid = entry["uid"]
                if uid in eligible and entry["enabled"]:
                    slots.setdefault(uid, set()).add(
                        (entry["enroll_machine_number"], entry["backup_number"])
                    )
            pending = list(slots)
            failed = []
            if pending:
                enable = _function(sdk, "_EnableUser", [_LONG, _LONG, _LONG, _LONG, _BOOL])
                for uid in pending[:EXPIRY_BATCH_SIZE]:
                    for terminal, backup in slots[uid]:
                        if not enable(machine, uid, terminal, backup, False):
                            failed.append(uid)
                            break
            return {"ok": True, "remaining": pending[EXPIRY_BATCH_SIZE:], "failed": failed}
    except (OSError, RuntimeError, sqlite3.Error, TypeError, ValueError) as error:
        return {"ok": False, "message": str(error)}


def get_device_users(ip=None, port=None):
    try:
        config = _device_config(ip, port)
    except (TypeError, ValueError) as error:
        return {"ok": False, "users": [], "message": str(error)}
    try:
        with _connected_sdk(config) as sdk:
            entries, error_message = _read_all_user_ids(sdk, config["machine_id"])
            if entries is None:
                return {"ok": False, "users": [], "message": error_message}
            users = {}
            for entry in entries:
                user = users.get(entry["uid"])
                if user is None:
                    user = {
                        "uid": entry["uid"],
                        "name": _read_user_name(sdk, config["machine_id"], entry["uid"]),
                        "fingerprints": None,
                        "enabled": entry["enabled"],
                    }
                    users[entry["uid"]] = user
                else:
                    user["enabled"] = user["enabled"] and entry["enabled"]
    except (ConnectionError, FileNotFoundError, OSError, RuntimeError, ValueError) as error:
        return {"ok": False, "users": [], "message": str(error)}
    return {
        "ok": True,
        "users": sorted(users.values(), key=lambda user: user["uid"]),
        "message": "Read {} enrolled user(s) from the terminal.".format(len(users)),
    }


def backup_fingerprint_template(biometric_user_id, ip=None, port=None):
    try:
        user_id = int(biometric_user_id)
        config = _device_config(ip, port)
    except (TypeError, ValueError) as error:
        return {"ok": False, "message": str(error)}
    if user_id < 1:
        return {"ok": False, "message": "The biometric user ID is invalid."}

    try:
        with _connected_sdk(config) as sdk:
            users, error_message = _read_all_user_ids(sdk, config["machine_id"])
            if users is None:
                return {"ok": False, "message": error_message}
            entries = [user for user in users if user["uid"] == user_id]
            if not entries:
                return {
                    "ok": False,
                    "message": "Biometric user ID {} was not found on the terminal.".format(user_id),
                }
            get_enroll_data = _function(
                sdk,
                "_GetEnrollData",
                [
                    _LONG, _LONG, _LONG, _LONG,
                    ctypes.POINTER(_LONG),
                    ctypes.POINTER(_Variant),
                    ctypes.POINTER(_LONG),
                ],
            )
            records = []
            seen = set()
            for entry in entries:
                key = (entry["enroll_machine_number"], entry["backup_number"])
                if key in seen:
                    continue
                seen.add(key)
                privilege = _LONG()
                password = _LONG()
                variant = _Variant()
                _oleaut32().VariantInit(ctypes.byref(variant))
                try:
                    success = get_enroll_data(
                        config["machine_id"],
                        user_id,
                        entry["enroll_machine_number"],
                        entry["backup_number"],
                        ctypes.byref(privilege),
                        ctypes.byref(variant),
                        ctypes.byref(password),
                    )
                    if not success:
                        code = _last_error(sdk, config["machine_id"])
                        message = "Realtime SDK could not read template {} for user {}.".format(
                            entry["backup_number"],
                            user_id,
                        )
                        if code is not None:
                            message += " SDK error code {}.".format(code)
                        return {"ok": False, "message": message}
                    records.append({
                        "uid": user_id,
                        "enroll_machine_number": entry["enroll_machine_number"],
                        "backup_number": entry["backup_number"],
                        "privilege": privilege.value,
                        "password": password.value,
                        "template": _variant_to_record(variant),
                    })
                finally:
                    _variant_clear(variant)
            encrypted_data = _protect_template_records(records)
    except (ConnectionError, FileNotFoundError, MemoryError, OSError, RuntimeError, ValueError) as error:
        return {"ok": False, "message": str(error)}
    return {
        "ok": True,
        "encrypted_data": encrypted_data,
        "template_count": len(records),
        "message": "Saved {} fingerprint template(s) to this Windows account's encrypted local vault.".format(
            len(records)
        ),
    }


def restore_fingerprint_templates(template_records, ip=None, port=None):
    try:
        config = _device_config(ip, port)
    except (TypeError, ValueError) as error:
        return {"ok": False, "restored": 0, "message": str(error)}
    if not template_records:
        return {"ok": True, "restored": 0, "message": "No backed-up fingerprint templates are available."}

    restored = 0
    restored_users = set()
    try:
        with _connected_sdk(config) as sdk:
            set_enroll_data = _function(
                sdk,
                "_SetEnrollData",
                [
                    _LONG, _LONG, _LONG, _LONG, _LONG,
                    ctypes.POINTER(_Variant),
                    _LONG,
                ],
            )
            for item in template_records:
                uid = int(item["uid"])
                if uid < 1:
                    raise ValueError("A stored fingerprint record has an invalid biometric user ID.")
                records = _unprotect_template_records(item["encrypted_data"])
                for record in records:
                    if int(record["uid"]) != uid:
                        raise ValueError("Stored fingerprint record does not match its member.")
                    variant = _variant_from_record(record["template"])
                    try:
                        success = set_enroll_data(
                            config["machine_id"],
                            uid,
                            int(record["enroll_machine_number"]),
                            int(record["backup_number"]),
                            int(record["privilege"]),
                            ctypes.byref(variant),
                            int(record["password"]),
                        )
                        if not success:
                            code = _last_error(sdk, config["machine_id"])
                            message = "Realtime SDK could not restore template {} for user {}.".format(
                                record["backup_number"],
                                uid,
                            )
                            if code is not None:
                                message += " SDK error code {}.".format(code)
                            return {"ok": False, "restored": restored, "message": message}
                        restored += 1
                        restored_users.add(uid)
                    finally:
                        _variant_clear(variant)
    except (ConnectionError, FileNotFoundError, MemoryError, OSError, RuntimeError, ValueError) as error:
        return {
            "ok": False,
            "restored": restored,
            "restored_users": len(restored_users),
            "message": str(error),
        }
    return {
        "ok": True,
        "restored": restored,
        "restored_users": len(restored_users),
        "message": "Restored {} fingerprint template(s) to the terminal.".format(restored),
    }


def _punch_result(member):
    if member.get("frozen"):
        return "frozen"
    expiry_date = member.get("expiry_date")
    if expiry_date and expiry_date < date.today().isoformat():
        return "expired"
    if member.get("access_blocked"):
        return "blocked"
    if expiry_date:
        try:
            if (date.fromisoformat(expiry_date) - date.today()).days <= 5:
                return "expiring"
        except ValueError:
            return "blocked"
    return "active"


def sync_attendance_logs(ip=None, port=None):
    started_at = time.monotonic()
    try:
        config = _device_config(ip, port)
    except (TypeError, ValueError) as error:
        return {"ok": False, "synced": 0, "message": str(error)}

    try:
        with _connected_sdk(config) as sdk:
            read_logs = _function(
                sdk,
                "_ReadGeneralLogData",
                [_LONG, _BOOL],
            )
            if not read_logs(config["machine_id"], False):
                code = _last_error(sdk, config["machine_id"])
                message = "Realtime SDK could not read general attendance logs."
                if code is not None:
                    message += " Error code {}.".format(code)
                return {
                    "ok": False,
                    "synced": 0,
                    "elapsed_seconds": round(time.monotonic() - started_at, 3),
                    "message": message,
                }

            get_log = _function(
                sdk,
                "_GetGeneralLogData",
                [_LONG] + [ctypes.POINTER(_LONG)] * 10,
            )
            records = []
            while True:
                fields = [_LONG() for _ in range(10)]
                if not get_log(
                    config["machine_id"],
                    *(ctypes.byref(field) for field in fields)
                ):
                    break
                (
                    _terminal_number,
                    enroll_number,
                    _enroll_machine_number,
                    verify_mode,
                    year,
                    month,
                    day,
                    hour,
                    minute,
                    second,
                ) = (field.value for field in fields)
                records.append(
                    (
                        enroll_number,
                        verify_mode,
                        datetime(year, month, day, hour, minute, second)
                        .astimezone()
                        .isoformat(timespec="seconds"),
                    )
                )
    except (
        ConnectionError,
        FileNotFoundError,
        OSError,
        RuntimeError,
        sqlite3.Error,
        ValueError,
    ) as error:
        elapsed_seconds = round(time.monotonic() - started_at, 3)
        logger.warning(
            "Realtime attendance pull failed after %.3f seconds: %s",
            elapsed_seconds,
            error,
        )
        _get_debug_logger().info(
            "attendance_pull status=failed elapsed_seconds=%.3f message=%r",
            elapsed_seconds,
            str(error),
        )
        return {
            "ok": False,
            "synced": 0,
            "elapsed_seconds": elapsed_seconds,
            "message": str(error),
        }

    synced = 0
    with database.transaction() as connection:
        members = {
            member.get("biometric_uid"): member
            for member in database.list_records("members", connection)
        }
        for user_id, verify_mode, punch_time in records:
            if not database.record_biometric_punch(user_id, punch_time, connection):
                continue
            member = members.get(user_id)
            attendance_id = database.next_id("attendance", connection)
            item = {
                "id": attendance_id,
                "member_id": member.get("id") if member else None,
                "member_name": member.get("name", "Unknown user") if member else "Unknown user",
                "biometric_uid": user_id,
                "punch_time": punch_time,
                "device_name": "Realtime Fingerprint Terminal",
                "method": "Fingerprint",
                "verify_mode": verify_mode,
                "result": _punch_result(member) if member else "unknown",
                "days_left": (
                    (date.fromisoformat(member["expiry_date"]) - date.today()).days
                    if member and member.get("expiry_date")
                    else 0
                ),
            }
            database.save_record("attendance", item, connection)
            synced += 1
            if member and item["result"] in ("active", "expiring"):
                member["last_visit"] = date.today().isoformat()
                database.save_record("members", member, connection)
    elapsed_seconds = round(time.monotonic() - started_at, 3)
    _get_debug_logger().info(
        "attendance_pull status=completed records=%d imported=%d elapsed_seconds=%.3f",
        len(records),
        synced,
        elapsed_seconds,
    )
    return {
        "ok": True,
        "synced": synced,
        "elapsed_seconds": elapsed_seconds,
        "message": "Synchronized {} new attendance record(s).".format(synced),
    }


def run_auto_sync_once():
    with database.transaction() as connection:
        settings = database.get_settings(connection)
    if settings.get("biometric_auto_sync_enabled") is not True:
        return None
    return run_biometric_operation("sync_attendance_logs")


def auto_sync_worker(stop_event, interval_seconds=5):
    next_sync_at = time.monotonic()
    while not stop_event.wait(1):
        if time.monotonic() < next_sync_at:
            continue
        try:
            result = run_auto_sync_once()
        except BiometricOperationBusy:
            next_sync_at = time.monotonic() + interval_seconds
            continue
        except (OSError, RuntimeError, sqlite3.Error, ValueError):
            logger.exception("Background biometric attendance sync failed.")
            next_sync_at = time.monotonic() + interval_seconds
            continue
        if result is not None:
            if not result["ok"]:
                logger.warning("Background biometric attendance sync failed: %s", result["message"])
            next_sync_at = time.monotonic() + interval_seconds


def queue_attendance_sync(ip=None, port=None):
    _reserve_biometric_worker("sync_attendance_logs")

    def run_queued_sync():
        try:
            return _invoke_biometric_worker(
                "sync_attendance_logs",
                {"ip": ip, "port": port},
            )
        finally:
            _BIOMETRIC_OPERATION_LOCK.release()

    job_id = uuid.uuid4().hex
    try:
        future = _ATTENDANCE_SYNC_EXECUTOR.submit(run_queued_sync)
    except RuntimeError as error:
        _BIOMETRIC_OPERATION_LOCK.release()
        raise BiometricWorkerError(
            "Could not queue the biometric attendance pull."
        ) from error
    with _ATTENDANCE_SYNC_JOBS_LOCK:
        _ATTENDANCE_SYNC_JOBS[job_id] = future
        if len(_ATTENDANCE_SYNC_JOBS) > 50:
            for old_job_id, old_future in tuple(_ATTENDANCE_SYNC_JOBS.items()):
                if old_future.done():
                    _ATTENDANCE_SYNC_JOBS.pop(old_job_id, None)
                    if len(_ATTENDANCE_SYNC_JOBS) <= 50:
                        break
    return job_id


def get_attendance_sync_job(job_id):
    with _ATTENDANCE_SYNC_JOBS_LOCK:
        future = _ATTENDANCE_SYNC_JOBS.get(job_id)
    if future is None:
        return None
    if not future.done():
        return {"job_id": job_id, "status": "running"}
    try:
        result = future.result()
    except (
        BiometricOperationTimeout,
        BiometricWorkerError,
        ConnectionError,
        FileNotFoundError,
        MemoryError,
        OSError,
        RuntimeError,
        sqlite3.Error,
        ValueError,
    ) as error:
        return {"job_id": job_id, "status": "failed", "message": str(error)}
    if not result["ok"]:
        return {
            "job_id": job_id,
            "status": "failed",
            "message": result["message"],
        }
    return {
        "job_id": job_id,
        "status": "completed",
        "imported": result["synced"],
        "elapsed_seconds": result.get("elapsed_seconds"),
        "message": result["message"],
    }


def delete_user_from_device(biometric_user_id):
    try:
        user_id = int(biometric_user_id)
    except (TypeError, ValueError):
        return {"ok": False, "removed": 0, "message": "The biometric user ID is invalid."}
    if user_id < 1:
        return {"ok": False, "removed": 0, "message": "The biometric user ID is invalid."}

    try:
        config = _device_config()
    except (TypeError, ValueError) as error:
        return {"ok": False, "removed": 0, "message": str(error)}

    removed = 0
    failures = []
    try:
        with _connected_sdk(config) as sdk:
            machine_id = config["machine_id"]
            enable_device = _function(sdk, "_EnableDevice", [_LONG, _BOOL])
            try:
                if not enable_device(machine_id, False):
                    code = _last_error(sdk, machine_id)
                    message = "Realtime SDK could not disable terminal input before deleting user data."
                    if code is not None:
                        message += " SDK error code {}.".format(code)
                    failures.append(message)
                else:
                    users, error_message = _read_all_user_ids(sdk, machine_id)
                    if users is None:
                        failures.append(error_message)
                    else:
                        matching_users = [user for user in users if user["uid"] == user_id]
                        delete_enroll_data = _function(
                            sdk,
                            "_DeleteEnrollData",
                            [_LONG, _LONG, _LONG, _LONG],
                        )
                        for user in matching_users:
                            succeeded = delete_enroll_data(
                                machine_id,
                                user["uid"],
                                user["enroll_machine_number"],
                                user["backup_number"],
                            )
                            if succeeded:
                                removed += 1
                                continue

                            code = _last_error(sdk, machine_id)
                            message = (
                                "Realtime SDK could not delete enrollment for biometric user ID {} "
                                "(enrollment machine {}, backup {})."
                            ).format(
                                user_id,
                                user["enroll_machine_number"],
                                user["backup_number"],
                            )
                            if code is not None:
                                message += " SDK error code {}.".format(code)
                            failures.append(message)
            finally:
                if not enable_device(machine_id, True):
                    code = _last_error(sdk, machine_id)
                    message = "Realtime SDK could not restore terminal input after deletion."
                    if code is not None:
                        message += " SDK error code {}.".format(code)
                    failures.append(message)
    except (ConnectionError, FileNotFoundError, MemoryError, OSError, RuntimeError, ValueError) as error:
        failures.append(str(error))

    if failures:
        message = " ".join(failures)
        if removed:
            message = "Removed {} terminal enrollment slot(s) before failure. {}".format(
                removed,
                message,
            )
        return {"ok": False, "removed": removed, "message": message}
    if not removed:
        return {
            "ok": True,
            "removed": 0,
            "message": "No terminal enrollment slot was found for biometric user ID {}.".format(user_id),
        }
    return {
        "ok": True,
        "removed": removed,
        "message": "Removed {} terminal enrollment slot(s) for biometric user ID {}.".format(
            removed,
            user_id,
        ),
    }
