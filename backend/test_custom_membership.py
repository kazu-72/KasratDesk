import tempfile
import unittest
from datetime import date, timedelta
from pathlib import Path
from unittest.mock import patch

from flask import Flask
from openpyxl import load_workbook

from backend import database
from backend.excel_service import create_report_workbook
from backend.routes import api_blueprint


class CustomMembershipTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.previous_app_data_dir = database.APP_DATA_DIR
        self.previous_db_path = database.DB_PATH
        database.APP_DATA_DIR = Path(self.temp_dir.name)
        database.DB_PATH = database.APP_DATA_DIR / "kasratdesk.db"
        database.initialize()
        self.route_access_patch = patch(
            "backend.routes.set_user_access",
            return_value={"ok": False, "message": "hardware unavailable in tests"},
        )
        self.route_access_patch.start()
        self.biometric_access_patch = patch(
            "backend.biometric.set_user_access",
            return_value={"ok": False, "message": "hardware unavailable in tests"},
        )
        self.biometric_access_patch.start()

        app = Flask(__name__)
        app.register_blueprint(api_blueprint)
        self.client = app.test_client()

    def tearDown(self):
        self.route_access_patch.stop()
        self.biometric_access_patch.stop()
        database.APP_DATA_DIR = self.previous_app_data_dir
        database.DB_PATH = self.previous_db_path
        self.temp_dir.cleanup()

    def member_payload(self, name, phone, uid, **fields):
        return {
            "name": name,
            "phone": phone,
            "biometric_uid": uid,
            "plan_mode": "plan",
            "plan_id": 1,
            "plan_price": 1500,
            "gst_rate": 0,
            "start_date": date.today().isoformat(),
            "amount_paid": 1500,
            "mode": "Cash",
            "reference": "",
            **fields,
        }

    def test_plan_and_custom_memberships_persist_and_export(self):
        standard = self.client.post(
            "/api/members",
            json=self.member_payload(
                "Plan Member",
                "0000000001",
                1001,
                amount_paid=500,
            ),
        )
        self.assertEqual(standard.status_code, 201, standard.get_json())
        standard_member = standard.get_json()
        self.assertEqual(standard_member["plan_mode"], "plan")
        self.assertEqual(standard_member["pending_due"], 1000)

        open_ended = self.client.post(
            "/api/members",
            json=self.member_payload(
                "Complimentary Member",
                "0000000002",
                1002,
                plan_mode="custom",
                plan_id=None,
                plan_price=0,
                total_amount=0,
                amount_paid=0,
                expiry_date=None,
                custom_label="",
                notes="Friend / Family",
            ),
        )
        self.assertEqual(open_ended.status_code, 201, open_ended.get_json())
        open_member = open_ended.get_json()
        self.assertEqual(open_member["plan"], "Custom / No Plan")
        self.assertIsNone(open_member["plan_id"])
        self.assertIsNone(open_member["expiry_date"])
        self.assertEqual(open_member["pending_due"], 0)

        partial = self.client.post(
            "/api/members",
            json=self.member_payload(
                "Custom Deal Member",
                "0000000003",
                1003,
                plan_mode="custom",
                plan_id=None,
                plan_price=600,
                total_amount=600,
                amount_paid=200,
                expiry_date=(date.today() + timedelta(days=15)).isoformat(),
                custom_label="Walk-in",
                notes="One-time deal",
            ),
        )
        self.assertEqual(partial.status_code, 201, partial.get_json())
        partial_member = partial.get_json()
        self.assertEqual(partial_member["plan"], "Walk-in")
        self.assertEqual(partial_member["pending_due"], 400)

        no_expiry_details = self.client.get("/api/members/{}".format(open_member["id"]))
        self.assertEqual(no_expiry_details.get_json()["status"], "active")
        with patch("backend.biometric.set_user_access", return_value={"ok": False}):
            database.expire_memberships()
        with database.transaction() as connection:
            persisted_open_member = database.get_record("members", open_member["id"], connection)
            self.assertFalse(persisted_open_member["access_blocked"])
            self.assertEqual(persisted_open_member["plan_mode"], "custom")

        standard_renewal = self.client.post(
            "/api/payments",
            json={
                "member_id": standard_member["id"],
                "kind": "renewal",
                "plan_mode": "plan",
                "plan_id": standard_member["plan_id"],
                "plan_price": 1500,
                "gst_rate": 0,
                "amount_paid": 1500,
                "mode": "Cash",
                "reference": "",
                "payment_date": date.today().isoformat(),
            },
        )
        self.assertEqual(standard_renewal.status_code, 201, standard_renewal.get_json())
        self.assertEqual(standard_renewal.get_json()["paid"], 1500)
        self.assertEqual(standard_renewal.get_json()["plan_mode"], "plan")

        renewal = self.client.post(
            "/api/payments",
            json={
                "member_id": partial_member["id"],
                "kind": "renewal",
                "plan_mode": "custom",
                "plan_id": None,
                "plan_price": 900,
                "total_amount": 900,
                "gst_rate": 0,
                "amount_paid": 250,
                "expiry_date": None,
                "custom_label": "Extended Custom",
                "notes": "Renewed walk-in",
                "mode": "Cash",
                "reference": "",
                "payment_date": date.today().isoformat(),
            },
        )
        self.assertEqual(renewal.status_code, 201, renewal.get_json())
        self.assertEqual(renewal.get_json()["paid"], 250)
        self.assertIsNone(renewal.get_json()["plan_id"])

        details = self.client.get("/api/members/{}".format(partial_member["id"])).get_json()
        self.assertEqual(details["plan_mode"], "custom")
        self.assertIsNone(details["plan_id"])
        self.assertIsNone(details["expiry_date"])
        self.assertEqual(details["pending_due"], 1050)

        dashboard = self.client.get("/api/dashboard").get_json()
        self.assertEqual(dashboard["collected_today"]["amount"], 2450)

        workbook = load_workbook(create_report_workbook(), data_only=True)
        members_sheet = workbook["Members"]
        headers = [cell.value for cell in members_sheet[1]]
        plan_column = headers.index("Plan") + 1
        expiry_column = headers.index("Expiry Date") + 1
        mode_column = headers.index("Plan Mode") + 1
        row = next(
            row
            for row in members_sheet.iter_rows(min_row=2)
            if row[headers.index("Name")].value == "Complimentary Member"
        )
        self.assertEqual(row[plan_column - 1].value, "Custom / No Plan")
        self.assertEqual(row[expiry_column - 1].value, "No Expiry")
        self.assertEqual(row[mode_column - 1].value, "custom")
        workbook.close()


if __name__ == "__main__":
    unittest.main()
