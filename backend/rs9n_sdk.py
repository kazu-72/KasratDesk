import ctypes
import os
from pathlib import Path


_BOOL = ctypes.c_int32
_LONG = ctypes.c_int32
LOAD_WITH_ALTERED_SEARCH_PATH = 0x00000008


def load_sdk_dll(driver_dir):
    dll_path = Path(driver_dir).resolve() / "SBXPCDLL.dll"
    dll_directory = os.add_dll_directory(str(dll_path.parent))
    handle = None
    try:
        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        load_library = kernel32.LoadLibraryExW
        load_library.argtypes = [ctypes.c_wchar_p, ctypes.c_void_p, ctypes.c_uint32]
        load_library.restype = ctypes.c_void_p
        handle = load_library(
            str(dll_path),
            None,
            LOAD_WITH_ALTERED_SEARCH_PATH,
        )
        if not handle:
            raise ctypes.WinError(ctypes.get_last_error())
        library = ctypes.WinDLL(
            str(dll_path),
            handle=handle,
            use_last_error=True,
        )
    except (AttributeError, OSError, TypeError, ValueError):
        if handle:
            kernel32.FreeLibrary.argtypes = [ctypes.c_void_p]
            kernel32.FreeLibrary.restype = ctypes.c_int
            kernel32.FreeLibrary(handle)
        dll_directory.close()
        raise
    return dll_directory, library


def connect_tcpip(sdk, oleaut, machine_id, ip_address, port, password):
    connect = sdk._ConnectTcpip
    connect.argtypes = [
        _LONG,
        ctypes.POINTER(ctypes.c_void_p),
        _LONG,
        _LONG,
    ]
    connect.restype = _BOOL

    address = oleaut.SysAllocString(ip_address)
    if not address:
        raise MemoryError("Could not allocate the BSTR device address.")
    address_pointer = ctypes.c_void_p(address)
    try:
        return int(
            connect(
                int(machine_id),
                ctypes.byref(address_pointer),
                int(port),
                int(password),
            )
        )
    finally:
        oleaut.SysFreeString(address_pointer)
