import argparse
import ctypes
import socket
import platform
import sys
import threading
import time
from pathlib import Path

from backend.rs9n_sdk import connect_tcpip, load_sdk_dll


IP_ADDRESS = "192.168.1.224"
PORT = 5005
MACHINE_ID = 1
PASSWORD = 0
DRIVER_FILES = (
    "SBXPCDLL.dll",
    "SBPCCOMM.dll",
    "GEN_FONT.dll",
    "SBXPC.ocx",
    "SBXPCDLL_API.h",
)
_LONG = ctypes.c_int32
_BOOL = ctypes.c_int32
_DLL_DIRECTORY = None
_SDK = None


def _driver_dir():
    if getattr(sys, "frozen", False):
        beside_exe = Path(sys.executable).resolve().parent / "drivers"
        if beside_exe.is_dir():
            return beside_exe
        return Path(sys._MEIPASS) / "drivers"
    return Path(__file__).resolve().parent / "backend" / "drivers"


def _load_components():
    global _DLL_DIRECTORY, _SDK

    if sys.platform != "win32":
        raise RuntimeError("The Realtime SDK probe runs only on Windows.")
    if platform.architecture()[0] != "32bit":
        raise RuntimeError("The Realtime SDK is 32-bit; run this probe with 32-bit Python.")

    drivers = _driver_dir()
    missing = [name for name in DRIVER_FILES if not (drivers / name).is_file()]
    if missing:
        raise FileNotFoundError(
            "Missing Realtime SDK driver file(s) in {}: {}".format(
                drivers,
                ", ".join(missing),
            )
        )

    _DLL_DIRECTORY, _SDK = load_sdk_dll(drivers)
    oleaut = ctypes.OleDLL("oleaut32")
    oleaut.SysAllocString.argtypes = [ctypes.c_wchar_p]
    oleaut.SysAllocString.restype = ctypes.c_void_p
    oleaut.SysStringLen.argtypes = [ctypes.c_void_p]
    oleaut.SysStringLen.restype = ctypes.c_uint
    oleaut.SysFreeString.argtypes = [ctypes.c_void_p]
    oleaut.SysFreeString.restype = None

    disconnect = _SDK._Disconnect
    disconnect.argtypes = [_LONG]
    disconnect.restype = None

    get_last_error = _SDK._GetLastError
    get_last_error.argtypes = [_LONG, ctypes.POINTER(_LONG)]
    get_last_error.restype = _BOOL

    get_serial_number = _SDK._GetSerialNumber
    get_serial_number.argtypes = [
        _LONG,
        ctypes.POINTER(ctypes.c_void_p),
    ]
    get_serial_number.restype = _BOOL
    return oleaut, disconnect, get_last_error, get_serial_number


def _probe_dll():
    oleaut, disconnect, get_last_error, get_serial_number = _load_components()
    print(
        "DLL probe: {}:{} (Machine ID {}, password {})".format(
            IP_ADDRESS,
            PORT,
            MACHINE_ID,
            PASSWORD,
        )
    )

    connect_return = connect_tcpip(
        _SDK,
        oleaut,
        MACHINE_ID,
        IP_ADDRESS,
        PORT,
        PASSWORD,
    )
    print("_ConnectTcpip return value: {}".format(connect_return))

    if not connect_return:
        error_code = _LONG()
        error_query_return = int(get_last_error(MACHINE_ID, ctypes.byref(error_code)))
        print(
            "_GetLastError return value: {}; numeric code: {}".format(
                error_query_return,
                error_code.value,
            )
        )
        print("_GetSerialNumber: not called because the SDK connection failed.")
        print("If needed, run this separately with --com-test to inspect the OCX path.")
        return 1

    serial_pointer = ctypes.c_void_p()
    try:
        error_code = _LONG()
        error_query_return = int(get_last_error(MACHINE_ID, ctypes.byref(error_code)))
        print(
            "_GetLastError return value: {}; numeric code: {}".format(
                error_query_return,
                error_code.value,
            )
        )
        serial_return = int(
            get_serial_number(MACHINE_ID, ctypes.byref(serial_pointer))
        )
        print("_GetSerialNumber return value: {}".format(serial_return))
        if serial_return and serial_pointer.value:
            serial = ctypes.wstring_at(
                serial_pointer.value,
                oleaut.SysStringLen(serial_pointer),
            )
            print("Serial number: {}".format(serial))
        else:
            print("Serial number: unavailable")
    finally:
        if serial_pointer.value:
            oleaut.SysFreeString(serial_pointer)
        disconnect(MACHINE_ID)
        print("_Disconnect called.")
    return 0


def _probe_com():
    import pythoncom
    import win32com.client

    ocx_path = _driver_dir() / "SBXPC.ocx"
    type_library = pythoncom.LoadTypeLib(str(ocx_path))
    coclass_id = None
    for index in range(type_library.GetTypeInfoCount()):
        type_info = type_library.GetTypeInfo(index)
        if type_info.GetDocumentation(-1)[0] == "SBXPC":
            coclass_id = type_info.GetTypeAttr().iid
            break
    if coclass_id is None:
        raise RuntimeError("The SBXPC.ocx type library does not expose its SBXPC class.")

    print("COM probe: SBXPC.ocx read-only connection test.")
    pythoncom.CoInitialize()
    try:
        dispatch = pythoncom.CoCreateInstance(
            coclass_id,
            None,
            pythoncom.CLSCTX_INPROC_SERVER,
            pythoncom.IID_IDispatch,
        )
        device = win32com.client.Dispatch(dispatch)
        connect_return = device.ConnectTcpip(
            MACHINE_ID,
            IP_ADDRESS,
            PORT,
            PASSWORD,
        )
        print("COM ConnectTcpip return value: {!r}".format(connect_return))
        if connect_return:
            try:
                print("COM GetLastError result: {!r}".format(device.GetLastError(MACHINE_ID)))
                print(
                    "COM GetSerialNumber result: {!r}".format(
                        device.GetSerialNumber(MACHINE_ID)
                    )
                )
            finally:
                device.Disconnect(MACHINE_ID)
                print("COM Disconnect called.")
        else:
            print("COM GetLastError result: {!r}".format(device.GetLastError(MACHINE_ID)))
        return 0 if connect_return else 1
    finally:
        pythoncom.CoUninitialize()


def _packed_ipv4(ip_address):
    packed = socket.inet_aton(ip_address)
    return ctypes.c_int32(int.from_bytes(packed, byteorder=sys.byteorder)).value, packed


def _probe_event_capture(event_ip):
    if sys.platform != "win32":
        raise RuntimeError("The Realtime SDK event probe runs only on Windows.")
    if platform.architecture()[0] != "32bit":
        raise RuntimeError("The Realtime SDK is 32-bit; run this probe with 32-bit Python.")

    _load_components()
    callback_type = ctypes.WINFUNCTYPE(None, ctypes.c_void_p, ctypes.c_char_p)
    start_capture = _SDK._StartEventCapture
    start_capture.argtypes = [
        _LONG,
        _LONG,
        _LONG,
        callback_type,
        ctypes.c_void_p,
    ]
    start_capture.restype = _BOOL
    stop_capture = _SDK._StopEventCapture
    stop_capture.argtypes = []
    stop_capture.restype = None

    packed_ip, ip_bytes = _packed_ipv4(event_ip)
    print(
        "Event capture for 20 seconds: dwCommType=0 dwParam1={} "
        "(0x{:08X}, bytes {}) dwParam2={}".format(
            packed_ip,
            packed_ip & 0xFFFFFFFF,
            ip_bytes.hex(" "),
            PORT,
        )
    )
    print(
        "IPv4 bytes are from inet_aton (network order); dwParam1 is passed as a "
        "signed 32-bit host-order LONG (little-endian on x86)."
    )
    print(
        "The checked-in SDK header does not specify whether dwParam1 is the "
        "terminal IP or this PC's IP; use --event-ip to test either address."
    )
    output_lock = threading.Lock()

    def on_event(_context, xml):
        with output_lock:
            sys.stdout.buffer.write((xml or b"") + b"\n")
            sys.stdout.buffer.flush()

    callback = callback_type(on_event)
    try:
        start_return = int(
            start_capture(0, packed_ip, PORT, callback, None)
        )
        print("_StartEventCapture return value: {}".format(start_return))
        if not start_return:
            return 1
        deadline = time.monotonic() + 20
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            time.sleep(min(0.1, remaining))
        return 0
    finally:
        stop_capture()
        print("_StopEventCapture called.")


def main():
    parser = argparse.ArgumentParser(
        description="Read-only connection and serial-number probe for the Realtime RS9n."
    )
    parser.add_argument(
        "--com-test",
        action="store_true",
        help="separately test the vendor SBXPC.ocx COM path instead of the DLL",
    )
    parser.add_argument(
        "--event-test",
        action="store_true",
        help="capture and print read-only device XML events for 20 seconds",
    )
    parser.add_argument(
        "--event-ip",
        default=IP_ADDRESS,
        help="IPv4 passed as dwParam1 for --event-test (default: terminal IP)",
    )
    args = parser.parse_args()

    try:
        if args.event_test:
            return _probe_event_capture(args.event_ip)
        return _probe_com() if args.com_test else _probe_dll()
    finally:
        input("Press Enter...")


if __name__ == "__main__":
    sys.exit(main())
