import json
import logging
import os
import sqlite3
import threading
from contextlib import contextmanager
from datetime import date, datetime
from pathlib import Path

APP_DATA_DIR = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local")) / "KasratDesk"
DB_PATH = Path(os.environ.get("KASRATDESK_DB_PATH", APP_DATA_DIR / "kasratdesk.db"))
APP_DATA_DIR = DB_PATH.parent
_init_lock = threading.Lock()
COLLECTIONS = (
    "members",
    "bills",
    "attendance",
    "devices",
    "queue",
    "leads",
    "expenses",
    "plans",
    "pt_packages",
    "products",
    "sales",
    "trainers",
    "pt_clients",
    "pt_sessions",
)
logger = logging.getLogger(__name__)

DEFAULT_SETTINGS = {
    "biometric_ip": "192.168.1.224",
    "biometric_port": 5005,
    "biometric_machine_id": 1,
    "biometric_comm_password": 0,
    "gym_name": "Kasrat Fitness Club",
    "gym_address": "",
    "gym_phone": "",
    "gstin": "",
    "auto_block_time": "06:00",
    "auto_block_enabled": True,
    "biometric_auto_sync_enabled": False,
    "whatsapp_mode": "free",
    "wa_phone_number_id": "",
    "wa_access_token": "",
    "tpl_renewal": "Hi {name}, your {gym_name} membership expires on {expiry_date}. Please renew.",
    "tpl_due": "Hi {name}, a balance of {due_amount} is pending on your {gym_name} membership.",
    "tpl_receipt": "Hi {name}, we received {amount} at {gym_name}. Invoice {invoice_no}. Balance due: {due_amount}.",
}

DEFAULT_PLANS = [
    {"name": "Monthly", "duration_days": 30, "price": 1500, "gst_rate": 0},
    {"name": "Quarterly", "duration_days": 90, "price": 4000, "gst_rate": 0},
    {"name": "Half-Yearly", "duration_days": 180, "price": 7500, "gst_rate": 18},
    {"name": "Yearly", "duration_days": 365, "price": 13000, "gst_rate": 18},
]


def connect():
    APP_DATA_DIR.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(str(DB_PATH), timeout=10)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA journal_mode = WAL")
    return connection


def get_photos_dir():
    photos_dir = APP_DATA_DIR / "photos"
    photos_dir.mkdir(parents=True, exist_ok=True)
    return photos_dir


@contextmanager
def transaction():
    initialize()
    connection = connect()
    try:
        connection.execute("BEGIN IMMEDIATE")
        yield connection
        connection.commit()
    except Exception:
        connection.rollback()
        raise
    finally:
        connection.close()


def _encode(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def _decode(value):
    return json.loads(value)


def initialize():
    with _init_lock:
        connection = connect()
        try:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS counters (
                    name TEXT PRIMARY KEY,
                    value INTEGER NOT NULL
                );
                CREATE TABLE IF NOT EXISTS settings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    payload TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS migrations (
                    name TEXT PRIMARY KEY,
                    applied_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS biometric_templates (
                    member_id INTEGER PRIMARY KEY,
                    encrypted_data BLOB NOT NULL,
                    updated_at TEXT NOT NULL
                );
                CREATE TABLE IF NOT EXISTS biometric_punches (
                    biometric_user_id INTEGER NOT NULL,
                    punch_timestamp TEXT NOT NULL,
                    PRIMARY KEY (biometric_user_id, punch_timestamp)
                ) WITHOUT ROWID;
                """
            )
            for collection in COLLECTIONS:
                connection.execute(
                    'CREATE TABLE IF NOT EXISTS "{}" (id INTEGER PRIMARY KEY, payload TEXT NOT NULL)'.format(collection)
                )
            connection.execute(
                "CREATE INDEX IF NOT EXISTS idx_attendance_punch_time "
                "ON attendance(json_extract(payload, '$.punch_time'))"
            )
            punch_migration = connection.execute(
                "SELECT 1 FROM migrations WHERE name = 'attendance_to_biometric_punches'"
            ).fetchone()
            if not punch_migration:
                for row in connection.execute(
                    "SELECT payload FROM attendance"
                ).fetchall():
                    item = _decode(row["payload"])
                    if item.get("method") != "Fingerprint":
                        continue
                    user_id = item.get("biometric_uid")
                    punch_time = item.get("punch_time")
                    if user_id is not None and punch_time:
                        connection.execute(
                            "INSERT OR IGNORE INTO biometric_punches "
                            "(biometric_user_id, punch_timestamp) VALUES (?, ?)",
                            (int(user_id), str(punch_time)),
                        )
                connection.execute(
                    "INSERT INTO migrations(name, applied_at) VALUES "
                    "('attendance_to_biometric_punches', ?)",
                    (datetime.now().astimezone().isoformat(),),
                )
            member_columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(members)").fetchall()
            }
            for column, definition in (
                ("photo_path", "TEXT"),
                ("plan_mode", "TEXT DEFAULT 'plan'"),
                ("notes", "TEXT"),
            ):
                if column not in member_columns:
                    connection.execute(
                        'ALTER TABLE members ADD COLUMN "{}" {}'.format(column, definition)
                    )
            old_records = connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'records'"
            ).fetchone()
            migrated = connection.execute(
                "SELECT 1 FROM migrations WHERE name = 'records_to_entity_tables'"
            ).fetchone()
            if old_records and not migrated:
                for row in connection.execute("SELECT collection, id, payload FROM records").fetchall():
                    if row["collection"] in COLLECTIONS:
                        connection.execute(
                            'INSERT OR IGNORE INTO "{}"(id, payload) VALUES (?, ?)'.format(row["collection"]),
                            (row["id"], row["payload"]),
                        )
                connection.execute(
                    "INSERT INTO migrations(name, applied_at) VALUES ('records_to_entity_tables', ?)",
                    (datetime.now().astimezone().isoformat(),),
                )
            seeded = connection.execute(
                "SELECT 1 FROM migrations WHERE name = 'initial_defaults'"
            ).fetchone()
            if not seeded:
                for plan_id, plan in enumerate(DEFAULT_PLANS, 1):
                    connection.execute(
                        "INSERT OR IGNORE INTO plans(id, payload) VALUES (?, ?)",
                        (plan_id, _encode({"id": plan_id, **plan})),
                    )
                next_plan_id = connection.execute(
                    "SELECT COALESCE(MAX(id), 0) + 1 FROM plans"
                ).fetchone()[0]
                connection.execute(
                    "INSERT INTO counters(name, value) VALUES ('plans', ?) "
                    "ON CONFLICT(name) DO UPDATE SET value = MAX(value, excluded.value)",
                    (max(len(DEFAULT_PLANS) + 1, next_plan_id),),
                )
                device = {
                    "id": 1,
                    "name": "Realtime Fingerprint Terminal",
                    "location": "Gym entry",
                    "connection": "lan",
                    "role": "Entry & Access Control",
                    "ip": "192.168.1.224",
                    "port": 5005,
                    "comm_key": 0,
                    "has_relay": False,
                    "online": False,
                    "firmware": "Realtime",
                    "storage": None,
                    "last_seen": None,
                }
                connection.execute(
                    "INSERT OR IGNORE INTO devices(id, payload) VALUES (1, ?)",
                    (_encode(device),),
                )
                connection.execute(
                    "INSERT INTO counters(name, value) VALUES ('devices', ?) "
                    "ON CONFLICT(name) DO UPDATE SET value = MAX(value, excluded.value)",
                    (connection.execute("SELECT COALESCE(MAX(id), 0) + 1 FROM devices").fetchone()[0],),
                )
                connection.execute(
                    "INSERT INTO migrations(name, applied_at) VALUES ('initial_defaults', ?)",
                    (datetime.now().astimezone().isoformat(),),
                )
            connection.execute(
                "INSERT OR IGNORE INTO settings(id, payload) VALUES (1, ?)",
                (_encode(DEFAULT_SETTINGS),),
            )
            connection.commit()
        finally:
            connection.close()


def list_records(collection, connection=None):
    _validate_collection(collection)
    if connection is None:
        with transaction() as current:
            return list_records(collection, current)
    fields = "id, payload, photo_path, plan_mode, notes" if collection == "members" else "payload"
    rows = connection.execute(
        'SELECT {} FROM "{}" ORDER BY id'.format(fields, collection)
    ).fetchall()
    records = [_decode(row["payload"]) for row in rows]
    if collection == "members":
        for record, row in zip(records, rows):
            record["photo_path"] = row["photo_path"] or record.get("photo_path")
            record["plan_mode"] = row["plan_mode"] or record.get("plan_mode") or "plan"
            record["notes"] = row["notes"] if row["notes"] is not None else record.get("notes")
    return records


def get_record(collection, record_id, connection):
    _validate_collection(collection)
    fields = "payload, photo_path, plan_mode, notes" if collection == "members" else "payload"
    row = connection.execute(
        'SELECT {} FROM "{}" WHERE id = ?'.format(fields, collection),
        (int(record_id),),
    ).fetchone()
    if not row:
        return None
    record = _decode(row["payload"])
    if collection == "members":
        record["photo_path"] = row["photo_path"] or record.get("photo_path")
        record["plan_mode"] = row["plan_mode"] or record.get("plan_mode") or "plan"
        record["notes"] = row["notes"] if row["notes"] is not None else record.get("notes")
    return record


def save_record(collection, record, connection):
    _validate_collection(collection)
    record_id = int(record["id"])
    if collection == "members":
        record.setdefault("photo_path", None)
        record.setdefault("plan_mode", "plan")
        record.setdefault("notes", None)
        connection.execute(
            'INSERT INTO "{}"(id, payload, photo_path, plan_mode, notes) VALUES (?, ?, ?, ?, ?) '
            "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload, photo_path = excluded.photo_path, "
            "plan_mode = excluded.plan_mode, notes = excluded.notes".format(collection),
            (
                record_id,
                _encode(record),
                record.get("photo_path"),
                record.get("plan_mode"),
                record.get("notes"),
            ),
        )
        return record
    connection.execute(
        'INSERT INTO "{}"(id, payload) VALUES (?, ?) '
        "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload".format(collection),
        (record_id, _encode(record)),
    )
    return record


def delete_record(collection, record_id, connection):
    _validate_collection(collection)
    cursor = connection.execute(
        'DELETE FROM "{}" WHERE id = ?'.format(collection),
        (int(record_id),),
    )
    return cursor.rowcount > 0


def record_biometric_punch(biometric_user_id, punch_timestamp, connection):
    cursor = connection.execute(
        "INSERT OR IGNORE INTO biometric_punches "
        "(biometric_user_id, punch_timestamp) VALUES (?, ?)",
        (int(biometric_user_id), str(punch_timestamp)),
    )
    return cursor.rowcount == 1


def list_recent_attendance(connection, limit=100, on_date=None):
    limit = max(1, min(int(limit), 500))
    if on_date:
        rows = connection.execute(
            "SELECT payload FROM attendance "
            "WHERE substr(json_extract(payload, '$.punch_time'), 1, 10) = ? "
            "ORDER BY json_extract(payload, '$.punch_time') DESC, id DESC LIMIT ?",
            (str(on_date), limit),
        ).fetchall()
    else:
        rows = connection.execute(
            "SELECT payload FROM attendance "
            "ORDER BY json_extract(payload, '$.punch_time') DESC, id DESC LIMIT ?",
            (limit,),
        ).fetchall()
    return [_decode(row["payload"]) for row in rows]


def save_biometric_template(member_id, encrypted_data, connection):
    connection.execute(
        "INSERT INTO biometric_templates(member_id, encrypted_data, updated_at) "
        "VALUES (?, ?, ?) ON CONFLICT(member_id) DO UPDATE SET "
        "encrypted_data = excluded.encrypted_data, updated_at = excluded.updated_at",
        (int(member_id), sqlite3.Binary(encrypted_data), datetime.now().astimezone().isoformat()),
    )


def get_biometric_template(member_id, connection):
    row = connection.execute(
        "SELECT encrypted_data FROM biometric_templates WHERE member_id = ?",
        (int(member_id),),
    ).fetchone()
    return bytes(row["encrypted_data"]) if row else None


def list_biometric_templates(connection):
    return [
        {"member_id": row["member_id"], "encrypted_data": bytes(row["encrypted_data"])}
        for row in connection.execute(
            "SELECT member_id, encrypted_data FROM biometric_templates ORDER BY member_id"
        ).fetchall()
    ]


def delete_member_permanently(member_id):
    with transaction() as connection:
        member = get_record("members", member_id, connection)
        if member is None:
            return None

        member_id = int(member["id"])
        biometric_uid = member.get("biometric_uid")
        clients = [
            client for client in list_records("pt_clients", connection)
            if client.get("member_id") == member_id
        ]
        client_ids = {client.get("id") for client in clients}
        member_name = str(member.get("name", "")).casefold()
        same_name_members = [
            record for record in list_records("members", connection)
            if str(record.get("name", "")).casefold() == member_name
        ]

        for session in list_records("pt_sessions", connection):
            if session.get("member_id") == member_id or session.get("client_id") in client_ids:
                delete_record("pt_sessions", session["id"], connection)

        for collection in ("bills", "attendance", "pt_clients"):
            for record in list_records(collection, connection):
                if record.get("member_id") == member_id:
                    delete_record(collection, record["id"], connection)

        connection.execute(
            "DELETE FROM biometric_templates WHERE member_id = ?", (member_id,)
        )
        for command in list_records("queue", connection):
            linked_by_id = command.get("member_id") == member_id
            linked_by_uid = biometric_uid is not None and command.get("biometric_uid") == biometric_uid
            legacy_unique_name = (
                len(same_name_members) == 1
                and not command.get("member_id")
                and not command.get("biometric_uid")
                and str(command.get("member_name", "")).casefold() == member_name
            )
            if linked_by_id or linked_by_uid or legacy_unique_name:
                delete_record("queue", command["id"], connection)

        delete_record("members", member_id, connection)
        return member


def next_id(collection, connection):
    if collection != "invoices":
        _validate_collection(collection)
    row = connection.execute(
        "SELECT value FROM counters WHERE name = ?", (collection,)
    ).fetchone()
    if row:
        value = row["value"]
        connection.execute(
            "UPDATE counters SET value = ? WHERE name = ?", (value + 1, collection)
        )
        return value
    maximum = 1 if collection == "invoices" else connection.execute(
        'SELECT COALESCE(MAX(id), 0) + 1 FROM "{}"'.format(collection)
    ).fetchone()[0]
    connection.execute(
        "INSERT INTO counters(name, value) VALUES (?, ?)",
        (collection, maximum + 1),
    )
    return maximum


def _validate_collection(collection):
    if collection not in COLLECTIONS:
        raise ValueError("Unknown SQLite data collection: " + str(collection))


def get_settings(connection):
    row = connection.execute("SELECT payload FROM settings WHERE id = 1").fetchone()
    stored = _decode(row["payload"]) if row else {}
    return {**DEFAULT_SETTINGS, **stored}


def save_settings(settings, connection):
    connection.execute(
        "INSERT INTO settings(id, payload) VALUES (1, ?) "
        "ON CONFLICT(id) DO UPDATE SET payload = excluded.payload",
        (_encode(settings),),
    )


def expired_blocked_uids():
    today = date.today().isoformat()
    return {
        member["biometric_uid"]
        for member in list_records("members")
        if member.get("access_blocked") and member.get("biometric_uid") is not None
        and member.get("expiry_date") and member["expiry_date"] < today
    }


def expire_memberships():
    today = date.today().isoformat()
    updated = 0
    biometric_user_ids = []
    with transaction() as connection:
        members = list_records("members", connection)
        for member in members:
            expiry_date = member.get("expiry_date")
            if expiry_date and expiry_date < today:
                if not member.get("access_blocked"):
                    member["access_blocked"] = True
                    save_record("members", member, connection)
                    updated += 1
                if member.get("biometric_uid") is not None:
                    biometric_user_ids.append(member["biometric_uid"])
    if biometric_user_ids:
        from .biometric import run_biometric_operation

        failed = 0
        while biometric_user_ids:
            result = run_biometric_operation(
                "disable_expired_users", biometric_user_ids=biometric_user_ids
            )
            if not result["ok"]:
                raise RuntimeError(result["message"])
            failed += len(result["failed"])
            biometric_user_ids = result["remaining"]
        if failed:
            raise RuntimeError("Could not disable {} expired biometric users".format(failed))
    return updated
