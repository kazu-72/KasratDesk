# KasratDesk

**[Download KasratDesk for Windows (.zip)](https://github.com/kazu-72/KasratDesk/releases/latest/download/KasratDesk-Windows-Core.zip)**

Extract the entire ZIP, open the GymManager folder and run `GymManager.exe`. Keep the `_internal` folder beside it. Live biometric sync requires the separate Realtime SDK.

Windows gym management software for memberships, billing, attendance and biometric devices.

Install Python dependencies with `python -m pip install -r requirements.txt`. In `frontend`, run `npm ci` and `npm run build`. Return to the repository root and run `python main.py`.

For biometric integration and packaging, supply the Realtime SDK files listed in GymManager.spec under `backend/drivers/`. Vendor binaries are excluded. The offline frontend demo uses synthetic placeholders.

Keep member records, backups, photos and device exports outside the repository.
