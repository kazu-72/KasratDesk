# -*- mode: python ; coding: utf-8 -*-
import os

project_root = SPECPATH

a = Analysis(
    [os.path.join(project_root, "backend", "biometric_worker.py")],
    pathex=[project_root],
    binaries=[],
    datas=[],
    hiddenimports=[
        "backend.biometric",
        "backend.database",
        "backend.rs9n_sdk",
    ],
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=["webview", "clr", "clr_loader", "flask"],
    noarchive=False,
    optimize=0,
)
pyz = PYZ(a.pure)

exe = EXE(
    pyz,
    a.scripts,
    a.binaries,
    a.datas,
    [],
    name="BiometricWorker",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
    disable_windowed_traceback=False,
    argv_emulation=False,
    target_arch=None,
    codesign_identity=None,
    entitlements_file=None,
)
