import ctypes
import subprocess


def configure_ethernet(interface_name):
    if not interface_name or not isinstance(interface_name, str):
        return False, "An Ethernet interface name is required."
    try:
        is_admin = bool(ctypes.windll.shell32.IsUserAnAdmin())
    except (AttributeError, OSError):
        is_admin = False
    if not is_admin:
        return False, "Administrator privileges are required to configure the Ethernet adapter."

    command = [
        "netsh",
        "interface",
        "ipv4",
        "set",
        "address",
        "name=" + interface_name,
        "source=static",
        "address=192.168.1.100",
        "mask=255.255.255.0",
        "gateway=none",
    ]
    try:
        result = subprocess.run(command, capture_output=True, text=True, timeout=15, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        return False, "Could not configure Ethernet: " + str(error)
    if result.returncode:
        detail = (result.stderr or result.stdout).strip()
        return False, detail or "netsh could not configure the Ethernet adapter."
    return True, "Ethernet configured to 192.168.1.100/24 without a gateway."
