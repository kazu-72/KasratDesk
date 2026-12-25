import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from flask import Flask

from backend import database
from backend.routes import api_blueprint


class MemberDeletionTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.previous_app_data_dir = database.APP_DATA_DIR
        self.previous_db_path = database.DB_PATH
        database.APP_DATA_DIR = Path(self.temp_dir.name)
        database.DB_PATH = database.APP_DATA_DIR / "kasratdesk.db"
        database.initialize()

        app = Flask(__name__)
        app.register_blueprint(api_blueprint)
        self.client = app.test_client()

    def tearDown(self):
        database.APP_DATA_DIR = self.previous_app_data_dir
        database.DB_PATH = self.previous_db_path
        self.temp_dir.cleanup()

    def test_delete_removes_member_history_linked_records_and_photos(self):
        member = {
            "id": 41,
            "name": "Test Member",
            "phone": "0000000004",
            "biometric_uid": 2041,
            "photo_path": "member_41_20260602123000000000.jpg",
        }
        photo_path = database.get_photos_dir() / member["photo_path"]
        photo_path.write_bytes(b"test")

        with database.transaction() as connection:
            database.save_record("members", member, connection)
            database.save_record("bills", {"id": 51, "member_id": 41}, connection)
            database.save_record("attendance", {"id": 61, "member_id": 41}, connection)
            database.save_record("pt_clients", {"id": 71, "member_id": 41}, connection)
            database.save_record("pt_sessions", {"id": 81, "client_id": 71}, connection)
            database.save_record(
                "queue",
                {"id": 91, "member_id": 41, "member_name": member["name"]},
                connection,
            )
            database.save_record(
                "queue",
                {"id": 92, "member_name": member["name"]},
                connection,
            )

        with patch("backend.routes.delete_user_from_device") as remove_from_device:
            response = self.client.delete("/api/members/41")
        remove_from_device.assert_not_called()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.get_json()["deleted"], True)
        self.assertFalse(photo_path.exists())
        self.assertEqual(self.client.get("/api/members/41").status_code, 404)
        with database.transaction() as connection:
            for collection in ("members", "bills", "attendance", "pt_clients", "queue"):
                self.assertEqual(database.list_records(collection, connection), [])
            sessions = database.list_records("pt_sessions", connection)
            self.assertFalse(any(session.get("client_id") == 71 for session in sessions))

    def test_delete_returns_json_404_for_missing_member(self):
        response = self.client.delete("/api/members/999")

        self.assertEqual(response.status_code, 404)
        self.assertEqual(response.get_json(), {"error": "Member not found"})

    def test_device_removal_failure_keeps_member_and_photo(self):
        member = {
            "id": 42,
            "name": "Offline Device Member",
            "phone": "0000000005",
            "biometric_uid": 9999,
            "photo_path": "member_42_20260602123000000000.jpg",
        }
        photo_path = database.get_photos_dir() / member["photo_path"]
        photo_path.write_bytes(b"test")
        with database.transaction() as connection:
            database.save_record("members", member, connection)

        with patch(
            "backend.routes.delete_user_from_device",
            return_value={
                "ok": False,
                "removed": 0,
                "message": "The biometric terminal is offline; its user data was not removed.",
            },
        ) as remove_from_device:
            response = self.client.delete(
                "/api/members/42",
                json={"remove_from_device": True},
            )

        self.assertEqual(response.status_code, 503)
        self.assertIn("offline", response.get_json()["error"])
        remove_from_device.assert_called_once_with(9999)
        self.assertTrue(photo_path.exists())
        self.assertEqual(self.client.get("/api/members/42").status_code, 200)

    def test_device_removal_succeeds_before_member_deletion(self):
        member = {
            "id": 43,
            "name": "Device Member",
            "phone": "0000000006",
            "biometric_uid": 9999,
        }
        with database.transaction() as connection:
            database.save_record("members", member, connection)

        with patch(
            "backend.routes.delete_user_from_device",
            return_value={
                "ok": True,
                "removed": 2,
                "message": "Removed 2 terminal enrollment slots for biometric user ID 9999.",
            },
        ) as remove_from_device:
            response = self.client.delete(
                "/api/members/43",
                json={"remove_from_device": True},
            )

        self.assertEqual(response.status_code, 200)
        self.assertTrue(response.get_json()["device_removal_confirmed"])
        self.assertEqual(response.get_json()["device_entries_removed"], 2)
        remove_from_device.assert_called_once_with(9999)
        self.assertEqual(self.client.get("/api/members/43").status_code, 404)


if __name__ == "__main__":
    unittest.main()
