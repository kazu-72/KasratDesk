# KasratDesk

KasratDesk is a Windows desktop app for running a gym. Front desk staff can register members, check attendance, renew plans and collect payments. Owners can review dues, expenses and membership trends. The app stores records locally in SQLite.

**[Download KasratDesk for Windows (.zip)](https://github.com/kazu-72/KasratDesk/releases/latest/download/KasratDesk-Windows-Core.zip)** · [All releases](https://github.com/kazu-72/KasratDesk/releases) · [Developer setup](#developer-setup)

## Install on Windows

1. Download **KasratDesk-Windows-Core.zip** from the link above. GitHub's **Code → Download ZIP** contains the source files.
2. Right-click the downloaded ZIP and choose **Extract All**.
3. Open the extracted **GymManager** folder and run **GymManager.exe**. Keep the `_internal` folder beside the executable.

The Windows package includes the app and its Python runtime. Live fingerprint sync requires a separate [biometric SDK](#biometric-devices).

## Set up your gym

1. Open **Hardware & WhatsApp Settings** to enter your gym details and review reminder templates.
2. In **Plans & PT Packages**, set membership prices, durations and applicable GST rates.
3. Open **All Members** to add your first member. For an existing member list, download the Excel template and match its columns before importing.
4. Record payments in **Billing & Dues** and check attendance in **Attendance & Biometric**.

> **Demo mode** uses temporary sample records. If you see Demo, reopen the desktop app and confirm the local service is running before entering real member details.

## Features

| Area | What you can do |
| --- | --- |
| Dashboard and members | Review membership status, find a member, renew a plan and check upcoming expiries. |
| Attendance | Monitor check-ins and sync attendance from compatible devices. |
| Leads CRM | Record enquiries, track trials and schedule follow-ups. |
| Billing and GST | Record payments, review outstanding balances and prepare GST invoices. |
| Personal training | Assign trainers, log sessions and track commissions. |
| Expenses and reports | Record costs, review monthly figures and membership trends, and export data to Excel. |

## Local data and backups

The public download contains no gym database, member photos or private backups. On a computer that already runs KasratDesk, the app can reopen existing records from the same Windows account.

Press **Win + R**, enter `%LOCALAPPDATA%\KasratDesk` and press **Enter** to open the default data folder.

| Location | Contents |
| --- | --- |
| `kasratdesk.db` | SQLite database with gym records and settings |
| `photos\` | Member photos |
| `backups\` | Database copies created through **Backup & Export** in settings |

Before an update or bulk import, create a database backup. Copy the backup and the separate photos folder to a secure location. Keep records, spreadsheets, device exports and credentials out of GitHub and public issue reports.

## Biometric devices

The Core release excludes the Realtime SDK. For live sync, obtain the compatible 32-bit SDK from your device supplier. Place the files listed in [GymManager.spec](GymManager.spec) in `GymManager\_internal\backend\drivers\`. Restart the app, enter the device IP address, port and machine ID in settings, then test the connection.

## Developer setup

The [React and TypeScript interface](frontend/src) runs in a pywebview desktop window. [main.py](main.py) starts the Flask service at `127.0.0.1:5000`. The [Python backend](backend) handles SQLite storage, Excel files and device communication.

From the repository root on Windows, use Python 3.12 and Node.js with npm. Choose 32-bit Python if you need the Realtime SDK.

```powershell
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
Set-Location frontend
npm ci
npm run build
Set-Location ..
```

Run with a separate development database to keep tests and experiments away from live gym records. These commands use the current PowerShell session.

```powershell
$env:KASRATDESK_DB_PATH = "$env:TEMP\KasratDesk-dev\test.db"
.\.venv\Scripts\python.exe -m unittest discover -s backend
.\.venv\Scripts\python.exe main.py
```

### Build the Windows package

The current packaging script requires the Realtime SDK files in `backend\drivers\`. After building the frontend, build the biometric worker first, then the desktop app.

```powershell
.\.venv\Scripts\python.exe -m pip install pyinstaller
.\.venv\Scripts\python.exe -m PyInstaller BiometricWorker.spec
.\.venv\Scripts\python.exe -m PyInstaller GymManager.spec
```

The output is in `dist\GymManager\`. The packaging script bundles the SDK files, so check redistribution rights before sharing a build.

## Troubleshooting

- **Missing files at startup?** Extract the full ZIP again and run the executable from the extracted folder.
- **Local service unavailable?** Close any other KasratDesk window and check whether another app is using port 5000.
- **Fingerprint device offline?** Check the SDK folder, device settings and network connection.
