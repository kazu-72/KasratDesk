import base64
import binascii
import csv
import io
import logging
import math
import re
import sqlite3
import time
from datetime import date, datetime, timedelta
from urllib.parse import quote

from flask import Blueprint, jsonify, make_response, request, send_file, send_from_directory

from . import database
from .biometric import (
    DEVICE_IP,
    DEVICE_PORT,
    BiometricOperationBusy,
    BiometricOperationTimeout,
    BiometricWorkerError,
    cached_connection_status,
    device_status,
    driver_status,
    get_device_config,
    get_attendance_sync_job,
    queue_attendance_sync,
    run_biometric_operation,
)
from .excel_service import (
    EXCEL_MIME_TYPE,
    ExcelImportError,
    create_member_import_template,
    create_report_workbook,
    import_members_from_workbook,
)

api_blueprint = Blueprint("api", __name__, url_prefix="/api")
MAX_PHOTO_BYTES = 2 * 1024 * 1024
_PHOTO_FILENAME = re.compile(r"member_\d+_\d+\.(?:jpg|png)\Z")
logger = logging.getLogger(__name__)


def test_connection(ip=None, port=None):
    return run_biometric_operation("test_connection", ip=ip, port=port)


def sync_device_time(ip=None, port=None):
    return run_biometric_operation("sync_device_time", ip=ip, port=port)


def set_user_access(biometric_user_id, enabled):
    return run_biometric_operation(
        "set_user_access",
        biometric_user_id=biometric_user_id,
        enabled=enabled,
    )


def get_device_users(ip=None, port=None):
    return run_biometric_operation("get_device_users", ip=ip, port=port)


def backup_fingerprint_template(biometric_user_id, ip=None, port=None):
    return run_biometric_operation(
        "backup_fingerprint_template",
        biometric_user_id=biometric_user_id,
        ip=ip,
        port=port,
    )


def restore_fingerprint_templates(template_records, ip=None, port=None):
    return run_biometric_operation(
        "restore_fingerprint_templates",
        template_records=template_records,
        ip=ip,
        port=port,
    )


def delete_user_from_device(biometric_user_id):
    return run_biometric_operation(
        "delete_user_from_device",
        biometric_user_id=biometric_user_id,
    )


class ApiError(Exception):
    def __init__(self, message, status=400):
        super().__init__(message)
        self.status = status


@api_blueprint.errorhandler(ApiError)
def handle_api_error(error):
    return jsonify({"error": str(error)}), error.status


@api_blueprint.errorhandler(BiometricOperationBusy)
def handle_biometric_operation_busy(error):
    return jsonify({"error": str(error)}), 409


@api_blueprint.errorhandler(BiometricOperationTimeout)
def handle_biometric_operation_timeout(error):
    return jsonify({"error": str(error)}), 504


@api_blueprint.errorhandler(BiometricWorkerError)
def handle_biometric_worker_error(error):
    return jsonify({"error": str(error)}), 503


def _body():
    body = request.get_json(silent=True)
    if body is None:
        return {}
    if not isinstance(body, dict):
        raise ApiError("Request body must be a JSON object.")
    return body


def _member_request_body():
    if request.is_json:
        return _body()
    body = request.form.to_dict()
    for field in ("biometric_uid", "plan_id", "gst_rate"):
        if field in body:
            try:
                body[field] = int(body[field])
            except ValueError as error:
                raise ApiError("{} must be a whole number.".format(field)) from error
    for field in ("plan_price", "amount_paid"):
        if field in body:
            try:
                body[field] = float(body[field])
            except ValueError as error:
                raise ApiError("{} must be a number.".format(field)) from error
    if "auto_fetch_fingerprint" in body:
        body["auto_fetch_fingerprint"] = body["auto_fetch_fingerprint"].strip().lower() in {
            "1", "true", "yes", "on",
        }
    return body


def _read_photo_data(uploaded_file=None, encoded_data=None):
    if uploaded_file is not None and encoded_data:
        raise ApiError("Upload either a photo file or photo_data, not both.")
    if uploaded_file is not None:
        if not uploaded_file.filename:
            raise ApiError("Choose a photo file.")
        data = uploaded_file.read(MAX_PHOTO_BYTES + 1)
    elif encoded_data:
        if not isinstance(encoded_data, str):
            raise ApiError("photo_data must be a base64-encoded JPEG or PNG image.")
        encoded = encoded_data.strip()
        if encoded.startswith("data:"):
            metadata, separator, encoded = encoded.partition(",")
            if not separator or metadata.split(";", 1)[0].lower() not in {
                "data:image/jpeg", "data:image/png",
            }:
                raise ApiError("Photo data must be a JPEG or PNG image.")
        if len(encoded) > ((MAX_PHOTO_BYTES + 2) // 3) * 4:
            raise ApiError("Photo must be 2 MB or smaller.")
        try:
            data = base64.b64decode(encoded, validate=True)
        except (binascii.Error, ValueError) as error:
            raise ApiError("photo_data must be valid base64.") from error
    else:
        return None

    if not data:
        raise ApiError("The photo file is empty.")
    if len(data) > MAX_PHOTO_BYTES:
        raise ApiError("Photo must be 2 MB or smaller.")
    if data.startswith(b"\xff\xd8\xff"):
        return data, "jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return data, "png"
    raise ApiError("Only valid JPEG and PNG photos are supported.")


def _write_member_photo(member_id, photo_data):
    data, extension = photo_data
    filename = "member_{}_{}.{}".format(member_id, datetime.now().strftime("%Y%m%d%H%M%S%f"), extension)
    target = database.get_photos_dir() / filename
    try:
        with target.open("xb") as photo_file:
            photo_file.write(data)
    except OSError:
        if target.is_file():
            target.unlink()
        raise
    return filename


def _remove_member_photo(filename):
    if not filename or not _PHOTO_FILENAME.fullmatch(filename):
        return
    photo_path = database.get_photos_dir() / filename
    if photo_path.is_file():
        for attempt in range(5):
            try:
                photo_path.unlink()
                break
            except PermissionError:
                if attempt == 4:
                    raise
                time.sleep(0.05)


def _delete_member_photo_files(member_id, photo_path=None):
    filename_prefix = "member_{}_".format(member_id)
    failures = []
    try:
        photos_dir = database.get_photos_dir()
        photo_paths = set(photos_dir.glob(filename_prefix + "*"))
        if (
            isinstance(photo_path, str)
            and photo_path
            and _PHOTO_FILENAME.fullmatch(photo_path)
            and photo_path.startswith(filename_prefix)
        ):
            photo_paths.add(photos_dir / photo_path)
    except OSError as error:
        logger.warning("Could not inspect member photos for member %s: %s", member_id, error)
        return ["member photo directory"]

    for candidate in photo_paths:
        try:
            if not candidate.is_file() or not candidate.name.startswith(filename_prefix):
                continue
            candidate.unlink()
        except OSError as error:
            logger.warning("Could not remove member photo %s: %s", candidate, error)
            failures.append(candidate.name)
    return failures


def _public_member(member):
    return {
        **member,
        "photo_url": "/api/photos/{}".format(member["photo_path"])
        if member.get("photo_path") else None,
    }


def _required(body, *fields):
    missing = [field for field in fields if field not in body]
    if missing:
        raise ApiError("Missing required field(s): " + ", ".join(missing))


def _records(collection):
    with database.transaction() as connection:
        return database.list_records(collection, connection)


def _record(collection, record_id, connection):
    result = database.get_record(collection, record_id, connection)
    if result is None:
        raise ApiError("Not found", 404)
    return result


def _create(collection, body):
    with database.transaction() as connection:
        item = {"id": database.next_id(collection, connection), **body}
        return database.save_record(collection, item, connection)


def _update(collection, record_id, body):
    with database.transaction() as connection:
        item = _record(collection, record_id, connection)
        item.update(body)
        return database.save_record(collection, item, connection)


def _today():
    return date.today().isoformat()


def _day_delta(iso_date):
    if not iso_date:
        return 0
    try:
        return (date.fromisoformat(iso_date) - date.today()).days
    except (TypeError, ValueError):
        return 0


def _member_state(member):
    if member.get("frozen"):
        return "frozen"
    if not member.get("expiry_date"):
        return "active"
    days = _day_delta(member.get("expiry_date"))
    if days < 0:
        return "expired"
    if days <= 5:
        return "expiring"
    return "active"


def _punch_result(member):
    state = _member_state(member)
    if state == "frozen":
        return state
    if state == "expired":
        return state
    if member.get("access_blocked"):
        return "blocked"
    return state


def _sync_member_access(member):
    biometric_uid = member.get("biometric_uid")
    if biometric_uid is None:
        return None
    enabled = (
        not member.get("frozen")
        and not member.get("access_blocked")
        and _member_state(member) != "expired"
    )
    return set_user_access(biometric_uid, enabled)


def _save_fingerprint_backup(member_id, encrypted_data):
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
        database.save_biometric_template(member_id, encrypted_data, connection)
        member["fingerprint_backed_up"] = True
        database.save_record("members", member, connection)
    return member


def _gst(amount, rate):
    half = round(float(amount) * float(rate) / 200)
    return half, half, float(amount) + half * 2


def _invoice_number(sequence, on_date):
    year, month = map(int, on_date[:7].split("-"))
    start = year if month >= 4 else year - 1
    return "KD/{:02d}-{:02d}/{:04d}".format(start % 100, (start + 1) % 100, sequence)


def _new_bill(
    member,
    kind,
    plan,
    subtotal,
    gst_rate,
    paid,
    mode,
    reference,
    on_date,
    connection,
    balance=None,
    plan_id=None,
    plan_mode=None,
):
    cgst, sgst, total = _gst(subtotal, gst_rate)
    paid = min(float(paid), total)
    sequence = database.next_id("invoices", connection)
    bill = {
        "id": database.next_id("bills", connection),
        "invoice_no": _invoice_number(sequence, on_date),
        "member_id": member["id"],
        "member_name": member["name"],
        "member_phone": member["phone"],
        "kind": kind,
        "plan": plan,
        "date": on_date,
        "subtotal": float(subtotal),
        "gst_rate": gst_rate,
        "cgst": cgst,
        "sgst": sgst,
        "total": total,
        "paid": paid,
        "balance": total - paid if balance is None else float(balance),
        "mode": mode,
        "reference": reference,
        "receipt_status": "Sent",
    }
    if plan_mode is not None:
        bill["plan_id"] = plan_id
        bill["plan_mode"] = plan_mode
    return database.save_record("bills", bill, connection)


def _wa_link(member, template, settings, extra=None):
    if settings.get("whatsapp_mode") != "free":
        return {}
    values = {
        "name": member.get("name", ""),
        "gym_name": settings.get("gym_name", ""),
        "expiry_date": member.get("expiry_date") or "No Expiry",
        "due_amount": "₹{:,.0f}".format(float(member.get("pending_due", 0))),
    }
    values.update(extra or {})
    text = template
    for key, value in values.items():
        text = text.replace("{" + key + "}", str(value))
    return {"wa_url": "https://wa.me/91{}?text={}".format(member.get("phone", ""), quote(text))}


def _nonnegative_amount(value, field_name):
    if isinstance(value, bool):
        raise ApiError("{} must be a non-negative number.".format(field_name))
    try:
        amount = float(value)
    except (TypeError, ValueError):
        raise ApiError("{} must be a non-negative number.".format(field_name))
    if not math.isfinite(amount) or amount < 0:
        raise ApiError("{} must be a non-negative number.".format(field_name))
    return amount


def _membership_terms(body, connection, existing=None):
    plan_mode = body.get(
        "plan_mode",
        existing.get("plan_mode", "plan") if existing else "plan",
    )
    if plan_mode not in ("plan", "custom"):
        raise ApiError("plan_mode must be 'plan' or 'custom'.")

    start_value = body.get(
        "start_date",
        existing.get("start_date", _today()) if existing else _today(),
    )
    try:
        start = date.fromisoformat(str(start_value))
    except (TypeError, ValueError):
        raise ApiError("Start Date must be a valid YYYY-MM-DD date.")

    if plan_mode == "plan":
        plan_id = body.get("plan_id", existing.get("plan_id") if existing else None)
        try:
            plan_id = int(plan_id)
        except (TypeError, ValueError):
            raise ApiError("Select a valid membership plan.")
        plan = _record("plans", plan_id, connection)
        price = _nonnegative_amount(
            body.get("plan_price", existing.get("plan_price", plan.get("price", 0)) if existing else plan.get("price", 0)),
            "Plan price",
        )
        try:
            gst_rate = int(body.get("gst_rate", plan.get("gst_rate", 0)) or 0)
        except (TypeError, ValueError):
            raise ApiError("GST rate must be 0 or 18.")
        if gst_rate not in (0, 18):
            raise ApiError("GST rate must be 0 or 18.")
        same_plan = (
            existing
            and existing.get("plan_mode", "plan") == "plan"
            and existing.get("plan_id") == plan_id
            and existing.get("start_date") == start.isoformat()
        )
        if same_plan and existing.get("expiry_date"):
            expiry = existing["expiry_date"]
        else:
            expiry = (start + timedelta(days=int(plan["duration_days"]))).isoformat()
        total = _gst(price, gst_rate)[2]
        label = plan["name"]
        custom_label = None
    else:
        if existing is None and "total_amount" not in body and "plan_price" not in body:
            raise ApiError("Total agreed amount is required for a custom membership.")
        price = _nonnegative_amount(
            body.get(
                "total_amount",
                body.get("plan_price", existing.get("plan_price", 0) if existing else 0),
            ),
            "Total agreed amount",
        )
        gst_rate = 0
        total = price
        custom_label = str(body.get("custom_label") or "").strip() or None
        label = custom_label or "Custom / No Plan"
        expiry_value = body.get(
            "expiry_date",
            existing.get("expiry_date") if existing else None,
        )
        if expiry_value in (None, ""):
            expiry = None
        else:
            try:
                expiry = date.fromisoformat(str(expiry_value)).isoformat()
            except (TypeError, ValueError):
                raise ApiError("Valid Until must be a valid YYYY-MM-DD date or No Expiry.")
            if expiry < start.isoformat():
                raise ApiError("Expiry Date cannot be before Start Date.")
        plan_id = None

    notes_value = body.get(
        "notes",
        existing.get("notes", "") if existing else custom_label or "",
    )
    notes = str(notes_value or "").strip()
    return {
        "plan_mode": plan_mode,
        "plan_id": plan_id,
        "plan": label,
        "custom_label": custom_label,
        "plan_price": price,
        "total_amount": total,
        "gst_rate": gst_rate,
        "start_date": start.isoformat(),
        "expiry_date": expiry,
        "notes": notes,
    }


def _current_member_total(member, connection):
    if member.get("total_amount") is not None:
        return float(member["total_amount"])
    price = float(member.get("plan_price", 0) or 0)
    if member.get("plan_mode") == "custom":
        return price
    gst_rate = member.get("gst_rate")
    if gst_rate is None and member.get("plan_id") is not None:
        plan = database.get_record("plans", member["plan_id"], connection)
        gst_rate = plan.get("gst_rate", 0) if plan else 0
    return _gst(price, gst_rate or 0)[2]


def _member_from_request(body, connection, is_edit=False, member_id=None):
    _required(body, "name", "phone", "biometric_uid")
    members = database.list_records("members", connection)
    try:
        uid = int(body["biometric_uid"])
    except (TypeError, ValueError):
        raise ApiError("Biometric ID must be a positive whole number.")
    if uid < 1:
        raise ApiError("Biometric ID must be a positive whole number.")
    if any(m.get("biometric_uid") == uid and m.get("id") != member_id for m in members):
        raise ApiError("Biometric ID {} is already assigned.".format(uid), 409)
    if is_edit:
        member = _record("members", member_id, connection)
        member.update({
            key: body[key]
            for key in ("name", "phone", "email", "address", "biometric_uid")
            if key in body
        })
        for key in ("finger_slot", "rfid_card", "backup_pin"):
            if key in body:
                member[key] = body[key]
        membership_fields = {
            "plan_mode", "plan_id", "plan_price", "total_amount", "gst_rate",
            "start_date", "expiry_date", "custom_label", "notes",
        }
        if membership_fields.intersection(body):
            old_total = _current_member_total(member, connection)
            terms = _membership_terms(body, connection, member)
            member.update(terms)
            member["access_blocked"] = bool(
                member.get("frozen")
                or (
                    member.get("expiry_date")
                    and member["expiry_date"] < _today()
                )
            )
            member["pending_due"] = max(
                0,
                float(member.get("pending_due", 0) or 0) + terms["total_amount"] - old_total,
            )
        for bill in database.list_records("bills", connection):
            if bill.get("member_id") == member_id:
                bill["member_name"] = member["name"]
                bill["member_phone"] = member["phone"]
                database.save_record("bills", bill, connection)
        for checkin in database.list_records("attendance", connection):
            if checkin.get("member_id") == member_id:
                checkin["member_name"] = member["name"]
                checkin["biometric_uid"] = member["biometric_uid"]
                database.save_record("attendance", checkin, connection)
        return database.save_record("members", member, connection)

    _required(body, "start_date", "amount_paid", "mode")
    terms = _membership_terms(body, connection)
    paid = _nonnegative_amount(body["amount_paid"], "Amount paid")
    if paid > terms["total_amount"]:
        raise ApiError("Amount paid cannot exceed the total agreed amount.")
    if "due_amount" in body:
        due_amount = _nonnegative_amount(body["due_amount"], "Due amount")
        if not math.isclose(due_amount, terms["total_amount"] - paid, abs_tol=0.01):
            raise ApiError("Due amount must equal total agreed amount minus amount paid.")
    member = {
        "id": database.next_id("members", connection),
        "name": body["name"],
        "phone": body["phone"],
        "email": body.get("email", ""),
        "address": body.get("address", ""),
        "biometric_uid": uid,
        **terms,
        "pending_due": terms["total_amount"] - paid,
        "frozen": False,
        "frozen_on": None,
        "fingerprint_backed_up": False,
        "finger_slot": body.get("finger_slot", "Right Index"),
        "rfid_card": body.get("rfid_card", ""),
        "backup_pin": body.get("backup_pin", ""),
        "access_blocked": False,
        "last_visit": None,
    }
    database.save_record("members", member, connection)
    _new_bill(
        member,
        "New Membership",
        terms["plan"],
        terms["plan_price"],
        terms["gst_rate"],
        paid,
        body["mode"],
        body.get("reference", ""),
        _today(),
        connection,
        plan_id=terms["plan_id"],
        plan_mode=terms["plan_mode"],
    )
    return member


@api_blueprint.get("/health")
def health():
    return jsonify({"status": "ok", "engine": "local-flask"})


@api_blueprint.get("/dashboard")
def dashboard():
    members = _records("members")
    bills = _records("bills")
    attendance = _records("attendance")
    devices = _records("devices")
    today = _today()
    todays_bills = [b for b in bills if b.get("date") == today]
    todays_checkins = [c for c in attendance if c.get("punch_time", "").startswith(today)]
    states = [_member_state(m) for m in members]
    device = devices[0] if devices else {}
    device_connection = (
        cached_connection_status(
            device.get("ip", DEVICE_IP),
            device.get("port", DEVICE_PORT),
        )
        if device
        else None
    )
    risk_members = [
        m for m in members
        if m.get("last_visit") and m["last_visit"] < (date.today() - timedelta(days=7)).isoformat()
        and _member_state(m) in ("active", "expiring")
    ]
    return jsonify({
        "collected_today": {
            "amount": sum(float(b.get("paid", 0)) for b in todays_bills),
            "count": len(todays_bills),
            "cash": sum(float(b.get("paid", 0)) for b in todays_bills if b.get("mode") == "Cash"),
            "upi": sum(float(b.get("paid", 0)) for b in todays_bills if b.get("mode") == "UPI"),
            "card": sum(float(b.get("paid", 0)) for b in todays_bills if b.get("mode") == "Card"),
        },
        "dues": {
            "amount": sum(float(m.get("pending_due", 0)) for m in members),
            "members": sum(float(m.get("pending_due", 0)) > 0 for m in members),
        },
        "revenue_at_risk": {
            "amount": sum(float(m.get("pending_due", 0)) for m, state in zip(members, states) if state in ("expired", "expiring")),
            "members": sum(state in ("expired", "expiring") for state in states),
        },
        "checkins_today": {
            "biometric": sum(c.get("method") != "Manual" for c in todays_checkins),
            "manual": sum(c.get("method") == "Manual" for c in todays_checkins),
        },
        "members": {key: states.count(key) for key in ("active", "expiring", "frozen", "expired")},
        "renewals_due": sum(state in ("expired", "expiring") for state in states),
        "at_risk": {"inactive": len(risk_members), "high_risk": sum(
            m.get("last_visit", "") < (date.today() - timedelta(days=15)).isoformat() for m in risk_members
        )},
        "attention": [m for m, state in zip(members, states) if state in ("expired", "expiring", "frozen")][:10],
        "recent_checkins": sorted(attendance, key=lambda x: x.get("punch_time", ""), reverse=True)[:10],
        "device": {
            "connected": device_connection[0] if device_connection else None,
            "name": device.get("name", "Realtime"),
            "ip": device.get("ip", DEVICE_IP),
            "templates_backed_up": sum(bool(m.get("fingerprint_backed_up")) for m in members),
            "total_members": len(members),
            "last_pull": None,
        },
    })


@api_blueprint.get("/members")
def get_members():
    return jsonify([_public_member(member) for member in _records("members")])


@api_blueprint.get("/members/<int:member_id>")
def get_member_details(member_id):
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
        bills = [
            bill for bill in database.list_records("bills", connection)
            if bill.get("member_id") == member_id
        ]
        attendance = [
            checkin for checkin in database.list_records("attendance", connection)
            if checkin.get("member_id") == member_id
        ]
    ledger_paid = sum(float(bill.get("paid", 0) or 0) for bill in bills)
    member_paid = float(member.get("imported_amount_paid", 0) or 0)
    return jsonify({
        **_public_member(member),
        "status": _member_state(member),
        "total_paid": max(ledger_paid, member_paid),
        "recent_payments": sorted(
            bills, key=lambda bill: bill.get("date", ""), reverse=True
        )[:15],
        "recent_attendance": sorted(
            attendance, key=lambda checkin: checkin.get("punch_time", ""), reverse=True
        )[:15],
    })


@api_blueprint.get("/photos/<path:filename>")
def get_member_photo(filename):
    if not _PHOTO_FILENAME.fullmatch(filename):
        raise ApiError("Not found", 404)
    mimetype = "image/png" if filename.endswith(".png") else "image/jpeg"
    return send_from_directory(
        database.get_photos_dir(),
        filename,
        mimetype=mimetype,
        conditional=True,
    )


@api_blueprint.get("/members/<int:member_id>/history")
def member_history(member_id):
    with database.transaction() as connection:
        _record("members", member_id, connection)
        bills = [b for b in database.list_records("bills", connection) if b.get("member_id") == member_id]
        attendance = [c for c in database.list_records("attendance", connection) if c.get("member_id") == member_id]
    return jsonify({"bills": bills, "attendance": sorted(attendance, key=lambda x: x["punch_time"], reverse=True)[:15]})


@api_blueprint.post("/members")
def create_member():
    body = _member_request_body()
    photo_data = _read_photo_data(request.files.get("photo"), body.get("photo_data"))
    photo_path = None
    try:
        with database.transaction() as connection:
            member = _member_from_request(body, connection)
            if photo_data:
                photo_path = _write_member_photo(member["id"], photo_data)
                member["photo_path"] = photo_path
                database.save_record("members", member, connection)
    except (OSError, sqlite3.Error):
        if photo_path:
            _remove_member_photo(photo_path)
        raise
    access_result = _sync_member_access(member)
    if access_result and not access_result["ok"]:
        member["biometric_message"] = access_result["message"]
    if body.get("auto_fetch_fingerprint"):
        backup = backup_fingerprint_template(member["biometric_uid"])
        if backup["ok"]:
            member = _save_fingerprint_backup(member["id"], backup["encrypted_data"])
            member["biometric_message"] = backup["message"]
        else:
            member.setdefault("biometric_message", backup["message"])
    return jsonify(_public_member(member)), 201


@api_blueprint.put("/members/<int:member_id>")
def update_member(member_id):
    body = _body()
    with database.transaction() as connection:
        member = _member_from_request(body, connection, True, member_id)
    if {
        "plan_mode", "plan_id", "plan_price", "total_amount", "gst_rate",
        "start_date", "expiry_date",
    }.intersection(body):
        access_result = _sync_member_access(member)
        if access_result and not access_result["ok"]:
            member["biometric_message"] = access_result["message"]
    return jsonify(_public_member(member))


@api_blueprint.post("/members/<int:member_id>/photo")
def update_member_photo(member_id):
    body = _body() if request.is_json else request.form.to_dict()
    photo_data = _read_photo_data(request.files.get("photo"), body.get("photo_data"))
    if photo_data is None:
        raise ApiError("Choose a JPEG or PNG photo.")

    photo_path = None
    try:
        with database.transaction() as connection:
            member = _record("members", member_id, connection)
            old_photo_path = member.get("photo_path")
            photo_path = _write_member_photo(member_id, photo_data)
            member["photo_path"] = photo_path
            database.save_record("members", member, connection)
    except (OSError, sqlite3.Error):
        if photo_path:
            _remove_member_photo(photo_path)
        raise
    if old_photo_path and old_photo_path != photo_path:
        _remove_member_photo(old_photo_path)
    return jsonify(_public_member(member))


@api_blueprint.post("/members/<int:member_id>/freeze")
def freeze_member(member_id):
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
        member["frozen"] = True
        member["frozen_on"] = _today()
        member["access_blocked"] = True
        database.save_record("members", member, connection)
    access_result = _sync_member_access(member)
    if access_result and not access_result["ok"]:
        member["biometric_message"] = access_result["message"]
    return jsonify(member)


@api_blueprint.post("/members/<int:member_id>/unfreeze")
def unfreeze_member(member_id):
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
        if member.get("frozen_on") and member.get("expiry_date"):
            try:
                paused = max(0, (date.today() - date.fromisoformat(member["frozen_on"])).days)
                member["expiry_date"] = (date.fromisoformat(member["expiry_date"]) + timedelta(days=paused)).isoformat()
            except (TypeError, ValueError):
                pass
        member["frozen"] = False
        member["frozen_on"] = None
        member["access_blocked"] = _member_state(member) == "expired"
        database.save_record("members", member, connection)
    access_result = _sync_member_access(member)
    if access_result and not access_result["ok"]:
        member["biometric_message"] = access_result["message"]
    return jsonify(member)


@api_blueprint.delete("/members/<int:member_id>")
def delete_member(member_id):
    body = _body()
    remove_from_device = body.get("remove_from_device", False)
    if not isinstance(remove_from_device, bool):
        raise ApiError("remove_from_device must be a boolean.")

    with database.transaction() as connection:
        existing_member = database.get_record("members", member_id, connection)
    if existing_member is None:
        return jsonify({"error": "Member not found"}), 404

    device_result = None
    biometric_uid = existing_member.get("biometric_uid")
    if remove_from_device:
        if biometric_uid is None:
            raise ApiError("This member has no Device UID to remove from the RS9n.")
        device_result = delete_user_from_device(biometric_uid)
        if not device_result["ok"]:
            return jsonify({"error": device_result["message"]}), 503

    member = database.delete_member_permanently(member_id)
    if member is None:
        return jsonify({"error": "Member not found"}), 404

    response = {
        "deleted": True,
        "member_id": member_id,
        "device_removal_confirmed": bool(device_result and device_result["ok"]),
        "device_entries_removed": int(device_result["removed"]) if device_result else 0,
    }
    if device_result:
        response["device_removal_message"] = device_result["message"]
    photo_failures = _delete_member_photo_files(member_id, member.get("photo_path"))
    if photo_failures:
        response["photo_cleanup_warning"] = (
            "The member was deleted, but some photo files could not be removed."
        )

    return jsonify(response), 200


@api_blueprint.get("/bills")
def get_bills():
    return jsonify(sorted(_records("bills"), key=lambda x: (x.get("date", ""), x["id"]), reverse=True))


@api_blueprint.post("/payments")
def create_payment():
    body = _body()
    _required(body, "member_id", "kind", "amount_paid", "mode", "payment_date")
    with database.transaction() as connection:
        member = _record("members", body["member_id"], connection)
        if body["kind"] == "due":
            paid = min(
                _nonnegative_amount(body["amount_paid"], "Amount paid"),
                float(member.get("pending_due", 0)),
            )
            member["pending_due"] = max(0, float(member.get("pending_due", 0)) - paid)
            bill = _new_bill(
                member, "Due Settlement", member.get("plan", ""), paid, 0, paid,
                body["mode"], body.get("reference", ""), body["payment_date"], connection,
                balance=member["pending_due"],
                plan_id=member.get("plan_id"),
                plan_mode=member.get("plan_mode", "plan"),
            )
        elif body["kind"] == "renewal":
            plan_mode = body.get("plan_mode", "plan")
            if plan_mode == "plan":
                _required(body, "plan_id", "plan_price")
                try:
                    plan_id = int(body["plan_id"])
                except (TypeError, ValueError):
                    raise ApiError("Select a valid membership plan.")
                plan = _record("plans", plan_id, connection)
                price = _nonnegative_amount(body["plan_price"], "Plan price")
                try:
                    gst_rate = int(body.get("gst_rate", plan.get("gst_rate", 0)) or 0)
                except (TypeError, ValueError):
                    raise ApiError("GST rate must be 0 or 18.")
                if gst_rate not in (0, 18):
                    raise ApiError("GST rate must be 0 or 18.")
                paid = _nonnegative_amount(body["amount_paid"], "Amount paid")
                total = _gst(price, gst_rate)[2]
                if paid > total:
                    raise ApiError("Amount paid cannot exceed the renewal total.")
                try:
                    payment_date = date.fromisoformat(str(body["payment_date"]))
                except (TypeError, ValueError):
                    raise ApiError("Payment Date must be a valid YYYY-MM-DD date.")
                expiry_base = max(
                    member.get("expiry_date") or payment_date.isoformat(),
                    payment_date.isoformat(),
                )
                member.update({
                    "plan_mode": "plan",
                    "plan": plan["name"],
                    "custom_label": None,
                    "plan_id": plan["id"],
                    "plan_price": price,
                    "total_amount": total,
                    "gst_rate": gst_rate,
                    "expiry_date": (
                        date.fromisoformat(expiry_base) + timedelta(days=int(plan["duration_days"]))
                    ).isoformat(),
                })
                bill = _new_bill(
                    member,
                    "Renewal",
                    plan["name"],
                    price,
                    gst_rate,
                    paid,
                    body["mode"],
                    body.get("reference", ""),
                    payment_date.isoformat(),
                    connection,
                    plan_id=plan["id"],
                    plan_mode="plan",
                )
            elif plan_mode == "custom":
                if "total_amount" not in body and "plan_price" not in body:
                    raise ApiError("Total agreed amount is required for a custom renewal.")
                price = _nonnegative_amount(
                    body.get("total_amount", body.get("plan_price")),
                    "Total agreed amount",
                )
                paid = _nonnegative_amount(body["amount_paid"], "Amount paid")
                if paid > price:
                    raise ApiError("Amount paid cannot exceed the total agreed amount.")
                try:
                    payment_date = date.fromisoformat(str(body["payment_date"]))
                except (TypeError, ValueError):
                    raise ApiError("Payment Date must be a valid YYYY-MM-DD date.")
                expiry_value = body.get("expiry_date", member.get("expiry_date"))
                if expiry_value in (None, ""):
                    expiry = None
                else:
                    try:
                        expiry = date.fromisoformat(str(expiry_value)).isoformat()
                    except (TypeError, ValueError):
                        raise ApiError("Valid Until must be a valid YYYY-MM-DD date or No Expiry.")
                    if expiry < payment_date.isoformat():
                        raise ApiError("Expiry Date cannot be before the renewal date.")
                custom_label = str(body.get("custom_label") or "").strip() or None
                label = custom_label or "Custom / No Plan"
                member.update({
                    "plan_mode": "custom",
                    "plan": label,
                    "custom_label": custom_label,
                    "plan_id": None,
                    "plan_price": price,
                    "total_amount": price,
                    "gst_rate": 0,
                    "expiry_date": expiry,
                    "notes": str(body.get("notes", member.get("notes", custom_label or "")) or "").strip(),
                })
                bill = _new_bill(
                    member,
                    "Renewal",
                    label,
                    price,
                    0,
                    paid,
                    body["mode"],
                    body.get("reference", ""),
                    payment_date.isoformat(),
                    connection,
                    plan_id=None,
                    plan_mode="custom",
                )
            else:
                raise ApiError("plan_mode must be 'plan' or 'custom'.")
            member["pending_due"] = float(member.get("pending_due", 0)) + bill["balance"]
        else:
            raise ApiError("Payment kind must be 'due' or 'renewal'.")
        if not member.get("frozen") and (
            not member.get("expiry_date") or member["expiry_date"] >= _today()
        ):
            member["access_blocked"] = False
        database.save_record("members", member, connection)
    access_result = _sync_member_access(member)
    if access_result and not access_result["ok"]:
        bill["biometric_message"] = access_result["message"]
    return jsonify(bill), 201


@api_blueprint.get("/attendance/today")
def attendance_today():
    today = _today()
    items = [c for c in _records("attendance") if c.get("punch_time", "").startswith(today)]
    return jsonify(sorted(items, key=lambda x: x.get("punch_time", ""), reverse=True))


@api_blueprint.get("/attendance/recent")
def attendance_recent():
    with database.transaction() as connection:
        items = database.list_recent_attendance(
            connection,
            limit=100,
            on_date=_today(),
        )
        members = {
            member["id"]: member
            for member in database.list_records("members", connection)
        }
    return jsonify([
        {**item, "pending_due": members.get(item.get("member_id"), {}).get("pending_due", 0)}
        for item in items
    ])


@api_blueprint.post("/attendance/manual")
def manual_attendance():
    body = _body()
    _required(body, "member_id")
    with database.transaction() as connection:
        member = _record("members", body["member_id"], connection)
        item = {
            "id": database.next_id("attendance", connection),
            "member_id": member["id"],
            "member_name": member["name"],
            "biometric_uid": member["biometric_uid"],
            "punch_time": datetime.now().astimezone().isoformat(),
            "device_name": "Front Desk",
            "method": "Manual",
            "result": _punch_result(member),
            "days_left": _day_delta(member.get("expiry_date")),
        }
        database.save_record("attendance", item, connection)
        member["last_visit"] = _today()
        database.save_record("members", member, connection)
    return jsonify(item), 201


def _enqueue(command, member, device=None, completed_address=None):
    devices = [device] if device else _records("devices")
    capability = driver_status()
    for target in devices:
        if target.get("connection") == "usb" or target.get("role") == "Enrollment Only":
            continue
        if completed_address and (
            target.get("ip") == completed_address["ip"]
            and str(target.get("port", "")) == str(completed_address["port"])
        ):
            continue
        connection = cached_connection_status(target.get("ip", ""), target.get("port", 0))
        item = {
            "id": None,
            "created_at": datetime.now().astimezone().isoformat(),
            "command": command,
            "member_id": member["id"],
            "biometric_uid": member.get("biometric_uid"),
            "member_name": member["name"],
            "device_id": target["id"],
            "device_name": target["name"],
            "status": "pending",
            "reason": capability["message"] if not capability["ready"] else (
                "Device reachability has not been checked." if connection is None else
                "Device is offline." if not connection[0] else
                "The installed SDK currently does not implement this device command."
            ),
            "attempts": 1,
        }
        with database.transaction() as connection:
            item["id"] = database.next_id("queue", connection)
            database.save_record("queue", item, connection)


@api_blueprint.post("/biometric/sync-all")
def sync_all():
    blocked = 0
    access_updates = []
    with database.transaction() as connection:
        for member in database.list_records("members", connection):
            should_block = _member_state(member) in ("expired", "frozen")
            if should_block and not member.get("access_blocked"):
                member["access_blocked"] = True
                database.save_record("members", member, connection)
                blocked += 1
            if member.get("biometric_uid") is not None:
                access_updates.append((member["biometric_uid"], not should_block and not member.get("access_blocked")))
    access_messages = []
    for user_id, enabled in access_updates:
        result = set_user_access(user_id, enabled)
        if not result["ok"]:
            access_messages.append(result["message"])
    capability = driver_status()
    return jsonify({
        "blocked": blocked,
        "message": (
            access_messages[0] if access_messages else
            "" if capability["ready"] else capability["message"]
        ),
    })


def _set_access(member_id, blocked):
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
        requested_unblock = not blocked
        denied_by_membership = _member_state(member) in ("expired", "frozen")
        blocked = blocked or denied_by_membership
        member["access_blocked"] = blocked
        database.save_record("members", member, connection)
    access_result = set_user_access(member["biometric_uid"], not blocked)
    completed_address = get_device_config() if access_result["ok"] else None
    _enqueue(
        "Block" if blocked else "Unblock",
        member,
        completed_address=completed_address,
    )
    if denied_by_membership and requested_unblock:
        access_result = {
            "ok": False,
            "message": "Expired or frozen members cannot be enabled on the biometric terminal.",
        }
    if not access_result["ok"]:
        status = 409 if denied_by_membership and requested_unblock else 503
        return jsonify({"error": access_result["message"]}), status
    return jsonify({"ok": True, "message": access_result["message"]})


@api_blueprint.post("/biometric/block/<int:member_id>")
def block_member(member_id):
    return _set_access(member_id, True)


@api_blueprint.post("/biometric/unblock/<int:member_id>")
def unblock_member(member_id):
    return _set_access(member_id, False)


@api_blueprint.post("/biometric/backup/<int:member_id>")
def backup_fingerprint(member_id):
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
    result = backup_fingerprint_template(member.get("biometric_uid"))
    if not result["ok"]:
        return jsonify({"error": result["message"]}), 503
    member = _save_fingerprint_backup(member_id, result["encrypted_data"])
    return jsonify({
        "ok": True,
        "fingerprint_backed_up": member["fingerprint_backed_up"],
        "template_count": result["template_count"],
        "message": result["message"],
    })


@api_blueprint.get("/biometric/devices")
def get_devices():
    devices = _records("devices")
    for device in devices:
        connection = (
            cached_connection_status(
                device.get("ip", DEVICE_IP),
                device.get("port", DEVICE_PORT),
            )
            if device.get("connection") == "lan"
            else None
        )
        device["online"] = connection[0] if connection else (
            False if device.get("connection") == "usb" else None
        )
        if connection and connection[0]:
            device["last_seen"] = connection[1]
    return jsonify(devices)


@api_blueprint.get("/biometric/status")
def biometric_status():
    config = get_device_config()
    return jsonify({
        "ip": config["ip"],
        "port": config["port"],
        **device_status(config["ip"], config["port"]),
    })


@api_blueprint.post("/biometric/devices")
def create_device():
    body = _body()
    _required(body, "name", "location", "connection", "role", "ip", "port", "comm_key", "has_relay")
    if body["connection"] == "lan" and any(
        d.get("ip") == body["ip"] for d in _records("devices")
    ):
        raise ApiError("{} is already configured.".format(body["ip"]), 409)
    device = {
        **body,
        "online": None if body["connection"] == "lan" else False,
        "firmware": "Realtime",
        "storage": None if body["connection"] == "usb" else {
            "users": 0, "users_capacity": 3000, "fingerprints": 0,
            "fingerprints_capacity": 3000, "logs": 0, "logs_capacity": 100000,
        },
        "last_seen": None,
    }
    return jsonify(_create("devices", device)), 201


@api_blueprint.delete("/biometric/devices/<int:device_id>")
def delete_device(device_id):
    with database.transaction() as connection:
        if not database.delete_record("devices", device_id, connection):
            raise ApiError("Device not found", 404)
    return jsonify({"ok": True})


@api_blueprint.post("/biometric/discover")
def discover_devices():
    return jsonify([])


@api_blueprint.route("/biometric/devices/<int:device_id>/<action>", methods=["POST"])
def device_action(device_id, action):
    with database.transaction() as connection:
        device = _record("devices", device_id, connection)
    supported_actions = {"test", "unlock", "sync-time", "pull-logs", "restart", "push-all-active"}
    if action not in supported_actions:
        raise ApiError("Not found", 404)
    if action == "test":
        return jsonify(test_connection(device.get("ip"), device.get("port")))
    if action == "unlock" and not device.get("has_relay"):
        raise ApiError("{} has no door lock attached.".format(device["name"]))
    if action == "unlock":
        return jsonify({
            "error": (
                "The SDK exposes door-status control, but does not define the relay unlock "
                "value or duration required for a safe timed unlock."
            )
        }), 501
    if action == "sync-time":
        result = sync_device_time(device.get("ip"), device.get("port"))
        if not result["ok"]:
            return jsonify({"error": result["message"]}), 503
        return jsonify(result)
    if action == "pull-logs":
        job_id = queue_attendance_sync(device.get("ip"), device.get("port"))
        return jsonify({"job_id": job_id, "status": "queued"}), 202
    if action == "push-all-active":
        with database.transaction() as connection:
            eligible = [
                member
                for member in database.list_records("members", connection)
                if _member_state(member) in ("active", "expiring")
                and not member.get("frozen")
                and not member.get("access_blocked")
            ]
            templates = [
                {
                    "uid": member["biometric_uid"],
                    "encrypted_data": database.get_biometric_template(member["id"], connection),
                }
                for member in eligible
            ]
        templates = [item for item in templates if item["encrypted_data"]]
        skipped = len(eligible) - len(templates)
        result = restore_fingerprint_templates(
            templates,
            device.get("ip"),
            device.get("port"),
        )
        if not result["ok"]:
            return jsonify({
                "error": result["message"],
                "pushed": result.get("restored_users", 0),
                "skipped": skipped,
            }), 503
        return jsonify({
            "pushed": result["restored_users"],
            "skipped": skipped,
            "restored_templates": result["restored"],
            "message": result["message"],
        })
    if action == "restart":
        return jsonify({
            "error": (
                "The SDK exposes power-off and power-on calls, not a safe restart operation. "
                "Restart the terminal using its physical controls."
            )
        }), 501
    raise ApiError("Unsupported biometric action.", 501)


@api_blueprint.get("/biometric/sync-jobs/<job_id>")
def attendance_sync_job(job_id):
    result = get_attendance_sync_job(job_id)
    if result is None:
        raise ApiError("Attendance sync job not found.", 404)
    return jsonify(result)


@api_blueprint.get("/biometric/devices/<int:device_id>/users")
def device_users(device_id):
    with database.transaction() as connection:
        device = _record("devices", device_id, connection)
    if device.get("connection") != "lan":
        return jsonify({"error": "The Realtime SDK user-list API requires a LAN terminal."}), 400
    result = get_device_users(device.get("ip"), device.get("port"))
    if not result["ok"]:
        return jsonify({"error": result["message"]}), 503
    return jsonify(result["users"])


@api_blueprint.post("/biometric/enroll/<int:member_id>")
def enroll_fingerprint(member_id):
    with database.transaction() as connection:
        _record("members", member_id, connection)
        body = _body()
        _required(body, "device_id", "finger_slot")
        _record("devices", body["device_id"], connection)
    return jsonify({
        "error": (
            "Remote fingerprint enrollment is not exposed by the Realtime SDK. "
            "Enroll this numeric Biometric ID directly on the terminal, then use "
            "Verify ID on Machine in KasratDesk."
        )
    }), 501


@api_blueprint.get("/biometric/live-feed")
def live_feed():
    members = {m["id"]: m for m in _records("members")}
    entries = sorted(_records("attendance"), key=lambda x: x.get("punch_time", ""), reverse=True)[:12]
    return jsonify([{**item, "pending_due": members.get(item["member_id"], {}).get("pending_due", 0)} for item in entries])


@api_blueprint.get("/biometric/queue")
def get_queue():
    return jsonify(sorted(_records("queue"), key=lambda x: x.get("created_at", ""), reverse=True))


@api_blueprint.post("/biometric/queue/retry")
def retry_queue():
    completed = waiting = 0
    devices = {d["id"]: d for d in _records("devices")}
    capability = driver_status()
    with database.transaction() as connection:
        for item in database.list_records("queue", connection):
            if item.get("status") == "completed":
                continue
            item["attempts"] = int(item.get("attempts", 0)) + 1
            device = devices.get(item.get("device_id"))
            connection = (
                cached_connection_status(device.get("ip", ""), device.get("port", 0))
                if device
                else None
            )
            item["status"] = "pending" if device else "failed"
            item["reason"] = (
                capability["message"] if device and not capability["ready"]
                else "Device reachability has not been checked." if device and connection is None
                else "Device is offline." if device and not connection[0]
                else "The installed SDK currently does not implement this device command."
                if device else "The device was removed from KasratDesk."
            )
            waiting += bool(device)
            database.save_record("queue", item, connection)
    return jsonify({"completed": completed, "waiting": waiting})


@api_blueprint.post("/whatsapp/remind/<int:member_id>")
def whatsapp_remind(member_id):
    body = _body()
    reminder_type = body.get("type")
    if reminder_type not in ("renewal", "due"):
        raise ApiError("Reminder type must be 'renewal' or 'due'.")
    with database.transaction() as connection:
        member = _record("members", member_id, connection)
        settings = database.get_settings(connection)
    key = "tpl_due" if reminder_type == "due" else "tpl_renewal"
    return jsonify(_wa_link(member, settings.get(key, ""), settings))


@api_blueprint.post("/whatsapp/remind-all")
def whatsapp_remind_all():
    count = sum(_member_state(m) in ("expired", "expiring") for m in _records("members"))
    return jsonify({"sent": count})


@api_blueprint.post("/whatsapp/invoice/<int:bill_id>")
def whatsapp_invoice(bill_id):
    with database.transaction() as connection:
        bill = _record("bills", bill_id, connection)
        member = _record("members", bill["member_id"], connection)
        settings = database.get_settings(connection)
    values = {
        "amount": "₹{:,.0f}".format(float(bill.get("paid", 0))),
        "invoice_no": bill.get("invoice_no", ""),
        "due_amount": "₹{:,.0f}".format(float(bill.get("balance", 0))),
    }
    return jsonify(_wa_link(member, settings.get("tpl_receipt", ""), settings, values))


@api_blueprint.get("/leads")
def get_leads():
    return jsonify(sorted(_records("leads"), key=lambda x: x.get("created_at", ""), reverse=True))


@api_blueprint.post("/leads")
def create_lead():
    body = _body()
    _required(body, "name", "phone", "interest", "note", "source")
    lead = {**body, "stage": "New", "created_at": datetime.now().astimezone().isoformat()}
    lead["follow_up_date"] = body.get("follow_up_date")
    return jsonify(_create("leads", lead)), 201


@api_blueprint.put("/leads/<int:lead_id>")
def update_lead(lead_id):
    body = _body()
    _required(body, "stage")
    return jsonify(_update("leads", lead_id, body))


@api_blueprint.delete("/leads/<int:lead_id>")
def delete_lead(lead_id):
    with database.transaction() as connection:
        if not database.delete_record("leads", lead_id, connection):
            raise ApiError("Lead not found", 404)
    return jsonify({"ok": True})


@api_blueprint.get("/expenses")
def get_expenses():
    return jsonify(sorted(_records("expenses"), key=lambda x: (x.get("date", ""), x["id"]), reverse=True))


@api_blueprint.post("/expenses")
def create_expense():
    body = _body()
    _required(body, "date", "category", "description", "amount", "paid", "recurring", "mode")
    return jsonify(_create("expenses", body)), 201


@api_blueprint.get("/plans")
def get_plans():
    return jsonify(_records("plans"))


@api_blueprint.post("/plans")
def create_plan():
    body = _body()
    _required(body, "name", "duration_days", "price", "gst_rate")
    return jsonify(_create("plans", body)), 201


@api_blueprint.put("/plans/<int:plan_id>")
def update_plan(plan_id):
    return jsonify(_update("plans", plan_id, _body()))


@api_blueprint.delete("/plans/<int:plan_id>")
def delete_plan(plan_id):
    with database.transaction() as connection:
        if not database.delete_record("plans", plan_id, connection):
            raise ApiError("Plan not found", 404)
    return jsonify({"ok": True})


@api_blueprint.get("/pt-packages")
def get_pt_packages():
    return jsonify(_records("pt_packages"))


@api_blueprint.post("/pt-packages")
def create_pt_package():
    body = _body()
    _required(body, "name", "sessions", "price", "commission_pct")
    return jsonify(_create("pt_packages", body)), 201


@api_blueprint.put("/pt-packages/<int:package_id>")
def update_pt_package(package_id):
    return jsonify(_update("pt_packages", package_id, _body()))


@api_blueprint.delete("/pt-packages/<int:package_id>")
def delete_pt_package(package_id):
    with database.transaction() as connection:
        if not database.delete_record("pt_packages", package_id, connection):
            raise ApiError("PT package not found", 404)
    return jsonify({"ok": True})


@api_blueprint.get("/products")
def get_products():
    return jsonify(_records("products"))


@api_blueprint.post("/products")
def create_product():
    body = _body()
    _required(body, "name", "category", "price", "stock", "low_stock_at")
    return jsonify(_create("products", body)), 201


@api_blueprint.put("/products/<int:product_id>")
def update_product(product_id):
    return jsonify(_update("products", product_id, _body()))


@api_blueprint.delete("/products/<int:product_id>")
def delete_product(product_id):
    with database.transaction() as connection:
        if not database.delete_record("products", product_id, connection):
            raise ApiError("Product not found", 404)
    return jsonify({"ok": True})


@api_blueprint.get("/sales/today")
def sales_today():
    today = _today()
    return jsonify([s for s in _records("sales") if s.get("sold_at", "").startswith(today)])


@api_blueprint.post("/sales")
def create_sale():
    body = _body()
    _required(body, "product_id", "qty", "mode")
    with database.transaction() as connection:
        product = _record("products", body["product_id"], connection)
        quantity = int(body["qty"])
        if quantity < 1:
            raise ApiError("Quantity must be at least one.")
        if quantity > int(product.get("stock", 0)):
            raise ApiError("Only {} {} in stock.".format(product.get("stock", 0), product["name"]), 409)
        product["stock"] -= quantity
        database.save_record("products", product, connection)
        sale = {
            "id": database.next_id("sales", connection),
            "sold_at": datetime.now().astimezone().isoformat(),
            "product_id": product["id"],
            "product_name": product["name"],
            "qty": quantity,
            "total": float(product["price"]) * quantity,
            "mode": body["mode"],
        }
        database.save_record("sales", sale, connection)
    return jsonify(sale), 201


@api_blueprint.get("/trainers")
def get_trainers():
    month = _today()[:7]
    clients = _records("pt_clients")
    sessions = _records("pt_sessions")
    result = []
    for trainer in _records("trainers"):
        trainer_clients = [c for c in clients if c["trainer_id"] == trainer["id"]]
        current = [s for s in sessions if s["trainer_id"] == trainer["id"] and s["date"].startswith(month)]
        result.append({
            **trainer, "clients": trainer_clients, "sessions_this_month": len(current),
            "commission_this_month": sum(s["commission"] for s in current),
        })
    return jsonify(result)


@api_blueprint.post("/trainers")
def create_trainer():
    body = _body()
    _required(body, "name", "phone", "role")
    trainer = _create("trainers", body)
    return jsonify({"ok": True, **trainer}), 201


@api_blueprint.post("/pt/assign")
def assign_pt():
    body = _body()
    _required(body, "trainer_id", "member_id", "package_id", "mode")
    with database.transaction() as connection:
        trainer = _record("trainers", body["trainer_id"], connection)
        member = _record("members", body["member_id"], connection)
        package = _record("pt_packages", body["package_id"], connection)
        client = {
            "id": database.next_id("pt_clients", connection),
            "trainer_id": trainer["id"],
            "member_id": member["id"],
            "member_name": member["name"],
            "package_name": package["name"],
            "sessions_total": package["sessions"],
            "sessions_left": package["sessions"],
            "price": package["price"],
            "commission_pct": package["commission_pct"],
            "start_date": _today(),
        }
        database.save_record("pt_clients", client, connection)
        _new_bill(member, "PT Package", package["name"], package["price"], 0, package["price"], body["mode"], "", _today(), connection)
    return jsonify(client), 201


@api_blueprint.post("/pt/clients/<int:client_id>/log-session")
def log_pt_session(client_id):
    with database.transaction() as connection:
        client = _record("pt_clients", client_id, connection)
        if int(client["sessions_left"]) <= 0:
            raise ApiError("No sessions left in this package.")
        client["sessions_left"] -= 1
        database.save_record("pt_clients", client, connection)
        commission = round(
            (float(client["price"]) / max(1, int(client["sessions_total"])))
            * float(client["commission_pct"]) / 100
        )
        session = {
            "id": database.next_id("pt_sessions", connection),
            "client_id": client["id"],
            "trainer_id": client["trainer_id"],
            "date": _today(),
            "commission": commission,
        }
        database.save_record("pt_sessions", session, connection)
    return jsonify(client)


def _months(from_month, to_month):
    try:
        start = date.fromisoformat(from_month + "-01")
        end = date.fromisoformat(to_month + "-01")
    except (TypeError, ValueError):
        raise ApiError("from and to must be calendar months in yyyy-MM format.")
    result = []
    cursor = start
    while cursor <= end and len(result) < 36:
        result.append(cursor.strftime("%Y-%m"))
        cursor = date(cursor.year + (cursor.month == 12), 1 if cursor.month == 12 else cursor.month + 1, 1)
    return result


@api_blueprint.get("/reports/monthly")
def monthly_report():
    months = _months(request.args.get("from", ""), request.args.get("to", ""))
    bills, sales, expenses = _records("bills"), _records("sales"), _records("expenses")
    return jsonify([{
        "month": month,
        "revenue": sum(float(b.get("paid", 0)) for b in bills if b.get("date", "").startswith(month))
            + sum(float(s.get("total", 0)) for s in sales if s.get("sold_at", "").startswith(month)),
        "expenses": sum(float(e.get("amount", 0)) for e in expenses if e.get("date", "").startswith(month)),
    } for month in months])


@api_blueprint.get("/reports/member-trend")
def member_trend():
    members = _records("members")
    result = []
    for month in _months(request.args.get("from", ""), request.args.get("to", "")):
        next_month = date(int(month[:4]) + (int(month[5:]) == 12), 1 if int(month[5:]) == 12 else int(month[5:]) + 1, 1)
        end_of_month = (next_month - timedelta(days=1)).isoformat()
        ref = min(end_of_month, _today())
        joined = [m for m in members if m.get("start_date", "") <= ref]
        active = sum(m.get("expiry_date", "") >= ref for m in joined)
        result.append({"month": month, "active": active, "expired": len(joined) - active})
    return jsonify(result)


@api_blueprint.get("/settings")
def get_settings():
    with database.transaction() as connection:
        return jsonify(database.get_settings(connection))


@api_blueprint.post("/settings")
def update_settings():
    body = _body()
    with database.transaction() as connection:
        settings = {**database.get_settings(connection), **body}
        database.save_settings(settings, connection)
    return jsonify(settings)


@api_blueprint.get("/export/payments")
def export_payments():
    start, end = request.args.get("from", ""), request.args.get("to", "")
    bills = [b for b in _records("bills") if (not start or b["date"] >= start) and (not end or b["date"] <= end)]
    output = io.StringIO(newline="")
    writer = csv.writer(output)
    writer.writerow(["Invoice No", "Date", "Member Name", "Type", "Plan", "Subtotal (INR)", "CGST", "SGST", "Total", "Paid", "Balance Due", "Mode", "Reference"])
    for bill in bills:
        writer.writerow([bill.get(k, "") for k in (
            "invoice_no", "date", "member_name", "kind", "plan", "subtotal", "cgst", "sgst",
            "total", "paid", "balance", "mode", "reference",
        )])
    response = make_response(output.getvalue())
    response.headers["Content-Type"] = "text/csv; charset=utf-8"
    response.headers["Content-Disposition"] = 'attachment; filename="kasratdesk-payments.csv"'
    return response


@api_blueprint.get("/export/excel")
def export_excel():
    return send_file(
        create_report_workbook(),
        mimetype=EXCEL_MIME_TYPE,
        as_attachment=True,
        download_name="KasratDesk_Report_{}.xlsx".format(_today()),
    )


@api_blueprint.get("/import/excel-template")
def download_excel_import_template():
    return send_file(
        create_member_import_template(),
        mimetype=EXCEL_MIME_TYPE,
        as_attachment=True,
        download_name="KasratDesk_Member_Import_Template.xlsx",
    )


@api_blueprint.post("/import/excel")
def import_excel():
    uploaded_file = request.files.get("file")
    if uploaded_file is None or not uploaded_file.filename:
        return jsonify({"error": "Choose an .xlsx file to import."}), 400
    if not uploaded_file.filename.lower().endswith(".xlsx"):
        return jsonify({"error": "Only .xlsx files are supported."}), 400
    update_existing = request.form.get("update_existing", "").strip().lower() in {
        "1", "true", "yes", "on",
    }
    try:
        result = import_members_from_workbook(uploaded_file.stream, update_existing)
    except ExcelImportError as error:
        return jsonify({"error": str(error)}), 400
    return jsonify(result)


@api_blueprint.post("/backup/db")
def backup_database():
    database.initialize()
    target_dir = database.APP_DATA_DIR / "backups"
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / ("kasratdesk-{}.db".format(_today()))
    source = database.connect()
    destination = None
    try:
        destination = sqlite3.connect(str(target))
        source.backup(destination)
    finally:
        source.close()
        if destination is not None:
            destination.close()
    return jsonify({"path": str(target)})


@api_blueprint.post("/system/ethernet/configure")
def configure_ethernet():
    from .system import configure_ethernet as configure

    body = _body()
    success, message = configure(body.get("interface_name"))
    if not success:
        return jsonify({"error": message}), 403
    return jsonify({"ok": True, "message": message})
