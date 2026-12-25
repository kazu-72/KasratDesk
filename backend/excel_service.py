import io
import math
import re
import sqlite3
from datetime import date, datetime, timedelta
from zipfile import BadZipFile

from openpyxl import Workbook, load_workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils.datetime import from_excel

from . import database

EXCEL_MIME_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
MEMBER_IMPORT_HEADERS = [
    "Name",
    "Phone",
    "Email",
    "Plan",
    "Start Date (YYYY-MM-DD)",
    "Expiry Date (YYYY-MM-DD)",
    "Amount Paid",
    "Due Amount",
    "Biometric User ID",
]
_CURRENCY_FORMAT = '#,##0.00;[Red]-#,##0.00'
_HEADER_FILL = PatternFill(fill_type="solid", fgColor="17365D")
_FIELD_NAMES = {
    "Biometric User ID": "biometric_uid",
    "Member Pending Due": "Member Pending Due",
}


class ExcelImportError(Exception):
    pass


def _style_sheet(worksheet, currency_columns=None, date_columns=None):
    currency_columns = set(currency_columns or ())
    date_columns = set(date_columns or ())
    worksheet.freeze_panes = "A2"
    worksheet.auto_filter.ref = worksheet.dimensions

    for cell in worksheet[1]:
        cell.fill = _HEADER_FILL
        cell.font = Font(bold=True, color="FFFFFF")
        cell.alignment = Alignment(vertical="center")

    for column_index, header in enumerate(worksheet[1], 1):
        column_name = str(header.value or "")
        values = [
            len(str(worksheet.cell(row=row_index, column=column_index).value or ""))
            for row_index in range(1, worksheet.max_row + 1)
        ]
        worksheet.column_dimensions[header.column_letter].width = min(max(max(values, default=0) + 2, 12), 42)
        for row_index in range(2, worksheet.max_row + 1):
            cell = worksheet.cell(row=row_index, column=column_index)
            if column_name in currency_columns and isinstance(cell.value, (int, float)):
                cell.number_format = _CURRENCY_FORMAT
            elif column_name in date_columns and cell.value:
                cell.number_format = (
                    "yyyy-mm-dd hh:mm" if isinstance(cell.value, datetime) else "yyyy-mm-dd"
                )


def _add_table_sheet(workbook, name, headers, rows, currency_columns=(), date_columns=()):
    worksheet = workbook.create_sheet(name)
    worksheet.append(headers)
    for row in rows:
        values = []
        for header in headers:
            field_name = _FIELD_NAMES.get(
                header,
                re.sub(r"[^a-z0-9]+", "_", header.casefold()).strip("_"),
            )
            value = row.get(field_name)
            if header in date_columns and isinstance(value, str) and value:
                try:
                    value = datetime.fromisoformat(value) if "T" in value or " " in value else date.fromisoformat(value)
                    if isinstance(value, datetime) and value.tzinfo is not None:
                        value = value.replace(tzinfo=None)
                except ValueError:
                    pass
            values.append(value)
        worksheet.append(values)
    _style_sheet(worksheet, currency_columns, date_columns)
    return worksheet


def _member_state(member, today):
    if member.get("frozen"):
        return "frozen"
    try:
        expired = date.fromisoformat(str(member.get("expiry_date", ""))) < today
    except ValueError:
        expired = False
    return "expired" if expired else "active"


def create_report_workbook():
    database.initialize()
    connection = database.connect()
    try:
        connection.execute("BEGIN")
        members = database.list_records("members", connection)
        bills = database.list_records("bills", connection)
        attendance = database.list_records("attendance", connection)
        leads = database.list_records("leads", connection)
        expenses = database.list_records("expenses", connection)
        sales = database.list_records("sales", connection)
    finally:
        connection.close()

    today = date.today()
    active_members = sum(_member_state(member, today) == "active" for member in members)
    expired_members = sum(_member_state(member, today) == "expired" for member in members)
    total_collected = sum(float(bill.get("paid", 0) or 0) for bill in bills)
    total_collected += sum(float(sale.get("total", 0) or 0) for sale in sales)
    pending_dues = sum(float(member.get("pending_due", 0) or 0) for member in members)
    total_expenses = sum(float(expense.get("amount", 0) or 0) for expense in expenses)
    member_rows = []
    for member in members:
        row = dict(member)
        if row.get("plan_mode") == "custom" and not row.get("plan"):
            row["plan"] = "Custom / No Plan"
        row["expiry_date"] = row.get("expiry_date") or "No Expiry"
        member_rows.append(row)

    workbook = Workbook()
    summary = workbook.active
    summary.title = "Summary"
    summary.append(["Metric", "Value"])
    summary_rows = [
        ("Total Active Members", active_members),
        ("Expired Members", expired_members),
        ("Total Collected", total_collected),
        ("Pending Dues", pending_dues),
        ("Total Expenses", total_expenses),
        ("Net Balance", total_collected - total_expenses),
    ]
    for metric, value in summary_rows:
        summary.append([metric, value])
    _style_sheet(summary)
    for row_index in range(4, 8):
        summary.cell(row=row_index, column=2).number_format = _CURRENCY_FORMAT

    _add_table_sheet(
        workbook,
        "Members",
        [
            "ID", "Name", "Phone", "Email", "Biometric User ID", "Plan", "Plan Mode",
            "Custom Label", "Plan ID", "Plan Price", "Total Amount", "Start Date",
            "Expiry Date", "Pending Due", "Notes", "Frozen", "Imported Amount Paid",
            "Access Blocked", "Last Visit",
        ],
        member_rows,
        currency_columns=("Plan Price", "Total Amount", "Pending Due", "Imported Amount Paid"),
        date_columns=("Start Date", "Expiry Date", "Last Visit"),
    )
    member_by_id = {member.get("id"): member for member in members}
    payment_rows = []
    for bill in bills:
        member = member_by_id.get(bill.get("member_id"), {})
        payment_rows.append({
            **bill,
            "Member Pending Due": member.get("pending_due", 0),
        })
    _add_table_sheet(
        workbook,
        "Payments_Dues",
        [
            "ID", "Invoice No", "Member ID", "Member Name", "Member Phone", "Kind",
            "Plan", "Date", "Subtotal", "GST Rate", "CGST", "SGST", "Total",
            "Paid", "Balance", "Mode", "Reference", "Receipt Status", "Member Pending Due",
        ],
        payment_rows,
        currency_columns=("Subtotal", "CGST", "SGST", "Total", "Paid", "Balance", "Member Pending Due"),
        date_columns=("Date",),
    )
    _add_table_sheet(
        workbook,
        "Attendance",
        ["ID", "Member ID", "Member Name", "Biometric User ID", "Punch Time", "Method", "Result", "Device Name"],
        attendance,
        date_columns=("Punch Time",),
    )
    _add_table_sheet(
        workbook,
        "Leads",
        ["ID", "Name", "Phone", "Email", "Interest", "Note", "Source", "Follow-up Date", "Stage", "Created At"],
        leads,
        date_columns=("Follow-up Date", "Created At"),
    )
    _add_table_sheet(
        workbook,
        "Expenses",
        ["ID", "Date", "Category", "Description", "Amount", "Paid", "Mode", "Reference"],
        expenses,
        currency_columns=("Amount", "Paid"),
        date_columns=("Date",),
    )

    output = io.BytesIO()
    workbook.save(output)
    output.seek(0)
    return output


def create_member_import_template():
    workbook = Workbook()
    worksheet = workbook.active
    worksheet.title = "Members"
    worksheet.append(MEMBER_IMPORT_HEADERS)
    start_date = date.today()
    worksheet.append([
        "Demo Member",
        "0000000001",
        "demo@example.com",
        "Monthly",
        start_date,
        start_date + timedelta(days=30),
        1500,
        0,
        1001,
    ])
    _style_sheet(
        worksheet,
        currency_columns=("Amount Paid", "Due Amount"),
        date_columns=("Start Date (YYYY-MM-DD)", "Expiry Date (YYYY-MM-DD)"),
    )
    output = io.BytesIO()
    workbook.save(output)
    output.seek(0)
    return output


def _normalize_phone(value):
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, (int, float)) and math.isfinite(float(value)) and float(value).is_integer():
        value = str(int(value))
    digits = re.sub(r"\D", "", str(value))
    if digits.startswith("91") and len(digits) == 12:
        digits = digits[2:]
    return digits


def _parse_date(value, epoch, default=None):
    if value is None or value == "":
        return default.isoformat() if default else ""
    if isinstance(value, datetime):
        return value.date().isoformat()
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        try:
            excel_date = from_excel(value, epoch)
            if isinstance(excel_date, datetime):
                return excel_date.date().isoformat()
            if isinstance(excel_date, date):
                return excel_date.isoformat()
        except (OverflowError, TypeError, ValueError):
            raise ValueError("date must be YYYY-MM-DD or a valid Excel date")
        raise ValueError("date must be YYYY-MM-DD or a valid Excel date")
    try:
        return date.fromisoformat(str(value).strip()).isoformat()
    except ValueError:
        raise ValueError("date must be YYYY-MM-DD or a valid Excel date")


def _parse_amount(value, field_name):
    if value is None or value == "":
        return None
    try:
        amount = float(value)
    except (TypeError, ValueError):
        raise ValueError("{} must be a number".format(field_name))
    if not math.isfinite(amount) or amount < 0:
        raise ValueError("{} must be a non-negative number".format(field_name))
    return amount


def _header_key(value):
    return re.sub(r"\s+", " ", str(value or "").strip()).casefold()


def _update_member_references(member, connection):
    for bill in database.list_records("bills", connection):
        if bill.get("member_id") == member["id"]:
            bill["member_name"] = member["name"]
            bill["member_phone"] = member["phone"]
            database.save_record("bills", bill, connection)
    for checkin in database.list_records("attendance", connection):
        if checkin.get("member_id") == member["id"]:
            checkin["member_name"] = member["name"]
            checkin["biometric_uid"] = member["biometric_uid"]
            database.save_record("attendance", checkin, connection)


def import_members_from_workbook(file_stream, update_existing=False):
    try:
        workbook = load_workbook(file_stream, data_only=True, read_only=True)
    except (BadZipFile, OSError, ValueError) as error:
        raise ExcelImportError("The uploaded file is not a valid .xlsx workbook.") from error

    try:
        worksheet = workbook.active
        rows = worksheet.iter_rows(values_only=True)
        headers = next(rows, None)
        if not headers:
            raise ExcelImportError("The workbook is empty.")
        header_indexes = {}
        for index, header in enumerate(headers):
            key = _header_key(header)
            if key and key not in header_indexes:
                header_indexes[key] = index

        name_index = header_indexes.get("name")
        phone_index = header_indexes.get("phone")
        if name_index is None or phone_index is None:
            raise ExcelImportError("The first worksheet must include Name and Phone columns.")

        records = []
        for row_number, values in enumerate(rows, start=2):
            if not any(value is not None and str(value).strip() for value in values):
                continue
            records.append((row_number, values))
        epoch = workbook.epoch
    finally:
        workbook.close()

    def value_at(values, header, default=None):
        index = header_indexes.get(_header_key(header))
        return values[index] if index is not None and index < len(values) else default

    result = {"imported": 0, "updated": 0, "skipped": 0, "errors": []}
    database.initialize()
    with database.transaction() as connection:
        members = database.list_records("members", connection)
        plans = database.list_records("plans", connection)
        plans_by_name = {str(plan.get("name", "")).strip().casefold(): plan for plan in plans}
        if not plans:
            raise ExcelImportError("No membership plans are configured.")
        members_by_phone = {}
        used_uids = {}
        for member in members:
            phone = _normalize_phone(member.get("phone"))
            if phone:
                members_by_phone.setdefault(phone, member)
            try:
                used_uids[int(member["biometric_uid"])] = member
            except (KeyError, TypeError, ValueError):
                continue
        next_uid = max(used_uids, default=1000) + 1
        plan_default = plans[0]

        for row_number, values in records:
            try:
                name = str(value_at(values, "Name", "") or "").strip()
                phone = _normalize_phone(value_at(values, "Phone"))
                if not name:
                    raise ValueError("Name is required")
                if not phone:
                    raise ValueError("Phone is required")
                if len(phone) < 10 or len(phone) > 15:
                    raise ValueError("Phone must contain 10 to 15 digits")

                existing = members_by_phone.get(phone)
                if existing and not update_existing:
                    result["skipped"] += 1
                    continue

                try:
                    existing_uid = int(existing["biometric_uid"]) if existing else None
                except (KeyError, TypeError, ValueError):
                    raise ValueError("Existing member has an invalid Biometric User ID")

                plan_name_value = value_at(values, "Plan")
                plan_name = str(plan_name_value or "").strip()
                plan_was_provided = bool(plan_name)
                if plan_was_provided:
                    plan = plans_by_name.get(plan_name.casefold())
                elif existing:
                    plan = next(
                        (item for item in plans if item.get("id") == existing.get("plan_id")),
                        plans_by_name.get(str(existing.get("plan", "")).strip().casefold()),
                    )
                else:
                    plan = None
                if plan_was_provided and plan is None:
                    raise ValueError("Plan '{}' was not found".format(str(plan_name_value).strip()))
                if plan is None:
                    plan = plan_default
                plan_changed = bool(existing and plan.get("id") != existing.get("plan_id"))

                start_input = value_at(values, "Start Date (YYYY-MM-DD)")
                if (start_input is None or start_input == "") and existing:
                    start_input = existing.get("start_date")
                start_value = _parse_date(start_input, epoch, date.today())
                expiry_value = _parse_date(value_at(values, "Expiry Date (YYYY-MM-DD)"), epoch)
                start = date.fromisoformat(start_value)
                if not expiry_value:
                    if existing and not plan_changed:
                        expiry_value = _parse_date(existing.get("expiry_date"), epoch)
                if not expiry_value:
                    expiry_value = (start + timedelta(days=int(plan.get("duration_days", 30)))).isoformat()
                expiry = date.fromisoformat(expiry_value)
                if expiry < start:
                    raise ValueError("Expiry Date cannot be before Start Date")
                paid = _parse_amount(value_at(values, "Amount Paid"), "Amount Paid")
                due = _parse_amount(value_at(values, "Due Amount"), "Due Amount")
                plan_price = (
                    float(existing.get("plan_price", 0) or 0)
                    if existing and not plan_was_provided and not plan_changed
                    else float(plan.get("price", 0) or 0)
                )
                gst_rate = float(plan.get("gst_rate", 0) or 0)
                total = plan_price + 2 * round(plan_price * gst_rate / 200)
                imported_paid = (
                    paid if paid is not None
                    else float(existing.get("imported_amount_paid", 0) or 0) if existing
                    else 0
                )
                if due is not None:
                    pending_due = due
                elif paid is not None:
                    pending_due = max(0, total - paid)
                elif existing:
                    pending_due = float(existing.get("pending_due", 0) or 0)
                else:
                    pending_due = max(0, total - imported_paid)

                uid_value = value_at(values, "Biometric User ID")
                if uid_value is None or str(uid_value).strip() == "":
                    uid = existing_uid if existing_uid is not None else next_uid
                    if not existing:
                        while uid in used_uids:
                            uid += 1
                        next_uid += 1
                else:
                    if isinstance(uid_value, bool):
                        raise ValueError("Biometric User ID must be a positive whole number")
                    try:
                        numeric_uid = float(uid_value)
                    except (TypeError, ValueError):
                        raise ValueError("Biometric User ID must be a whole number")
                    if not math.isfinite(numeric_uid) or not numeric_uid.is_integer() or numeric_uid < 1:
                        raise ValueError("Biometric User ID must be a positive whole number")
                    uid = int(numeric_uid)
                uid_owner = used_uids.get(uid)
                if uid_owner and (not existing or uid_owner.get("id") != existing.get("id")):
                    raise ValueError("Biometric User ID {} is already assigned".format(uid))

                email_value = value_at(values, "Email")
                email = (
                    str(email_value).strip()
                    if email_value is not None and str(email_value).strip()
                    else str(existing.get("email", "")) if existing else ""
                )
                if existing:
                    member = {
                        **existing,
                        "name": name,
                        "phone": phone,
                        "email": email,
                        "biometric_uid": uid,
                        "plan": plan["name"],
                        "plan_id": plan["id"],
                        "plan_price": plan_price,
                        "start_date": start.isoformat(),
                        "expiry_date": expiry.isoformat(),
                        "pending_due": pending_due,
                        "imported_amount_paid": imported_paid,
                    }
                    database.save_record("members", member, connection)
                    if existing_uid is not None:
                        used_uids.pop(existing_uid, None)
                    used_uids[uid] = member
                    members_by_phone[phone] = member
                    _update_member_references(member, connection)
                    result["updated"] += 1
                else:
                    member = {
                        "id": database.next_id("members", connection),
                        "name": name,
                        "phone": phone,
                        "email": email,
                        "biometric_uid": uid,
                        "plan": plan["name"],
                        "plan_id": plan["id"],
                        "plan_price": plan_price,
                        "start_date": start.isoformat(),
                        "expiry_date": expiry.isoformat(),
                        "pending_due": pending_due,
                        "imported_amount_paid": paid or 0,
                        "frozen": False,
                        "frozen_on": None,
                        "fingerprint_backed_up": False,
                        "finger_slot": "Right Index",
                        "rfid_card": "",
                        "backup_pin": "",
                        "access_blocked": False,
                        "last_visit": None,
                    }
                    database.save_record("members", member, connection)
                    members_by_phone[phone] = member
                    used_uids[uid] = member
                    result["imported"] += 1
            except (KeyError, TypeError, ValueError, OverflowError, sqlite3.IntegrityError) as error:
                result["skipped"] += 1
                result["errors"].append({"row": row_number, "reason": str(error)})

    return result
