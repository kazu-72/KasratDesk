# -*- mode: python ; coding: utf-8 -*-
import os

from PyInstaller.utils.hooks import collect_all

project_root = SPECPATH
frontend_candidates = [
    os.path.join("frontend", ".output", "public"),
    os.path.join("frontend", "dist", "client"),
    os.path.join("frontend", "dist"),
]
frontend_rel = next(
    (
        relative_path
        for relative_path in frontend_candidates
        if os.path.isfile(os.path.join(project_root, relative_path, "index.html"))
    ),
    None,
)
if frontend_rel is None:
    raise FileNotFoundError(
        "Built frontend index.html not found. Run npm run build in the frontend directory."
    )

datas = [(os.path.join(project_root, frontend_rel), frontend_rel)]
worker_executable = os.path.join(DISTPATH, "BiometricWorker.exe")
if not os.path.isfile(worker_executable):
    raise FileNotFoundError(
        "Build BiometricWorker.exe with BiometricWorker.spec before packaging KasratDesk."
    )
datas.append((worker_executable, "."))
drivers_dir = os.path.join(project_root, "backend", "drivers")
if not os.path.isdir(drivers_dir):
    raise FileNotFoundError(
        "Realtime SDK driver directory not found: {}".format(drivers_dir)
    )

required_driver_files = (
    "SBXPCDLL.dll",
    "SBPCCOMM.dll",
    "GEN_FONT.dll",
    "SBXPC.ocx",
    "SBXPCDLL_API.h",
)
missing_driver_files = [
    filename
    for filename in required_driver_files
    if not os.path.isfile(os.path.join(drivers_dir, filename))
]
if missing_driver_files:
    raise FileNotFoundError(
        "Realtime SDK package is incomplete; missing backend/drivers file(s): "
        + ", ".join(missing_driver_files)
    )

for filename in required_driver_files:
    datas.append((
        os.path.join(drivers_dir, filename),
        os.path.join("backend", "drivers"),
    ))

binaries = []
hiddenimports = [
    "backend",
    "backend.database",
    "backend.routes",
    "backend.biometric",
    "backend.system",
    "backend.excel_service",
    "openpyxl",
    "et_xmlfile",
]
webview_datas, webview_binaries, webview_hiddenimports = collect_all("webview")
datas += webview_datas
binaries += webview_binaries
hiddenimports += webview_hiddenimports

a = Analysis(
    [os.path.join(project_root, "main.py")],
    pathex=[project_root],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
    optimize=0,
)
sdk_dll_names = {"sbxpcdll.dll", "sbpccomm.dll", "gen_font.dll"}
a.binaries = [
    entry
    for entry in a.binaries
    if entry[0].replace("\\", "/").lower() not in sdk_dll_names
]
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    [],
    exclude_binaries=True,
    name="GymManager",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
coll = COLLECT(
    exe,
    a.binaries,
    a.datas,
    strip=False,
    upx=False,
    upx_exclude=[],
    name="GymManager",
)
