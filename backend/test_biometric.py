import ctypes
import sys
import threading
import tempfile
import time
import unittest
from contextlib import contextmanager
from datetime import date, datetime, timedelta
from pathlib import Path
from unittest.mock import patch

from flask import Flask

from backend import database
from backend import biometric
from backend import rs9n_sdk
import rs9n_probe
from backend.routes import api_blueprint


class _FakeFunction:
    def __init__(self, function):
        self.function = function
        self.argtypes = None
        self.restype = None

    def __call__(self, *args):
        return self.function(*args)


class BiometricIntegrationTests(unittest.TestCase):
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

    def fake_user_sdk(self, entries, name="Terminal User"):
        position = 0

        def get_user(_machine_id, *outputs):
            nonlocal position
            if position >= len(entries):
                return 0
            row = entries[position]
            position += 1
            for output, value in zip(outputs, row):
                ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = value
            return 1

        def get_user_name(_machine_id, _user_id, output):
            oleaut = biometric._oleaut32()
            pointer = oleaut.SysAllocStringLen(name, len(name))
            ctypes.cast(output, ctypes.POINTER(ctypes.c_void_p)).contents.value = pointer
            return 1

        return type(
            "FakeSDK",
            (),
            {
                "_ReadAllUserID": _FakeFunction(lambda *_args: 1),
                "_GetAllUserID": _FakeFunction(get_user),
                "_GetUserName1": _FakeFunction(get_user_name),
            },
        )()

    def tearDown(self):
        database.APP_DATA_DIR = self.previous_app_data_dir
        database.DB_PATH = self.previous_db_path
        self.temp_dir.cleanup()

    def test_attendance_log_sync_deduplicates_device_punches(self):
        member = {
            "id": 1,
            "name": "Test Member",
            "biometric_uid": 2041,
            "expiry_date": (date.today() + timedelta(days=30)).isoformat(),
            "access_blocked": False,
        }
        with database.transaction() as connection:
            database.save_record("members", member, connection)

        now = datetime.now().replace(microsecond=0)
        values = [1, member["biometric_uid"], 1, 1, now.year, now.month, now.day, now.hour, now.minute, now.second]
        log_position = 0
        read_calls = []

        def read_general_log(machine_id, read_mark):
            nonlocal log_position
            read_calls.append((machine_id, bool(read_mark)))
            log_position = 0
            return 1

        def get_general_log(_machine_id, *outputs):
            nonlocal log_position
            if log_position:
                return 0
            for output, value in zip(outputs, values):
                ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = value
            log_position += 1
            return 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_ReadGeneralLogData": _FakeFunction(read_general_log),
                "_GetGeneralLogData": _FakeFunction(get_general_log),
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            first = biometric.sync_attendance_logs()
            second = biometric.sync_attendance_logs()

        self.assertTrue(first["ok"], first)
        self.assertEqual(first["synced"], 1)
        self.assertTrue(second["ok"], second)
        self.assertEqual(second["synced"], 0)
        self.assertEqual(read_calls, [(1, False), (1, False)])
        self.assertEqual(sdk._ReadGeneralLogData.argtypes, [biometric._LONG, biometric._BOOL])
        self.assertEqual(sdk._ReadGeneralLogData.restype, biometric._BOOL)
        self.assertEqual(
            sdk._GetGeneralLogData.argtypes,
            [biometric._LONG] + [ctypes.POINTER(biometric._LONG)] * 10,
        )
        self.assertEqual(sdk._GetGeneralLogData.restype, biometric._BOOL)
        with database.transaction() as connection:
            attendance = database.list_records("attendance", connection)
        self.assertEqual(len(attendance), 1)
        self.assertEqual(attendance[0]["biometric_uid"], member["biometric_uid"])
        with database.transaction() as connection:
            punch_count = connection.execute(
                "SELECT COUNT(*) FROM biometric_punches"
            ).fetchone()[0]
        self.assertEqual(punch_count, 1)

    def test_auto_sync_setting_pauses_and_resumes_device_reads(self):
        with database.transaction() as connection:
            settings = database.get_settings(connection)
            self.assertFalse(settings["biometric_auto_sync_enabled"])

        with patch(
            "backend.biometric.run_biometric_operation",
            return_value={"ok": True, "synced": 2, "message": "ok"},
        ) as run_operation:
            self.assertIsNone(biometric.run_auto_sync_once())
            run_operation.assert_not_called()

            with database.transaction() as connection:
                settings = database.get_settings(connection)
                settings["biometric_auto_sync_enabled"] = True
                database.save_settings(settings, connection)

            self.assertEqual(
                biometric.run_auto_sync_once(),
                {"ok": True, "synced": 2, "message": "ok"},
            )
            run_operation.assert_called_once_with("sync_attendance_logs")

    def test_connection_waits_for_current_worker_before_testing_and_caching(self):
        responses = []
        def request_test():
            responses.append(self.client.post("/api/biometric/devices/1/test"))

        with (
            patch.dict(biometric._CONNECTION_STATUS, {}, clear=True),
            patch("backend.biometric._invoke_biometric_worker", return_value={"connected": True}) as invoke,
        ):
            with biometric._BIOMETRIC_OPERATION_LOCK:
                thread = threading.Thread(target=request_test)
                thread.start()
                deadline = time.monotonic() + 2
                while not biometric._BIOMETRIC_NEXT.locked() and time.monotonic() < deadline:
                    time.sleep(0.01)
                self.assertTrue(biometric._BIOMETRIC_NEXT.locked())
                invoke.assert_not_called()
                with self.assertRaises(biometric.BiometricOperationBusy):
                    biometric.queue_attendance_sync()
            thread.join(2)
            self.assertFalse(thread.is_alive())
            self.assertEqual(responses[0].status_code, 200)
            self.assertTrue(responses[0].get_json()["connected"])
            invoke.assert_called_once()
            device = self.client.get("/api/biometric/devices").get_json()[0]
            self.assertTrue(device["online"])
            invoke.return_value = {"connected": False}
            self.client.post("/api/biometric/devices/1/test")
            self.assertFalse(self.client.get("/api/biometric/devices").get_json()[0]["online"])

    def test_connection_wait_is_bounded_when_worker_stays_busy(self):
        self.assertTrue(biometric._BIOMETRIC_OPERATION_LOCK.acquire(blocking=False))
        try:
            with patch.object(biometric, "CONNECTION_TEST_WAIT_SECONDS", 0.01):
                response = self.client.post("/api/biometric/devices/1/test")
        finally:
            biometric._BIOMETRIC_OPERATION_LOCK.release()

        self.assertEqual(response.status_code, 409)
        self.assertFalse(biometric._BIOMETRIC_NEXT.locked())
        self.assertEqual(
            response.get_json()["error"],
            biometric.BIOMETRIC_BUSY_MESSAGE,
        )

    def test_worker_timeout_becomes_a_bounded_operation_error(self):
        timeout = biometric.subprocess.TimeoutExpired(["BiometricWorker.exe"], 15)
        with patch("backend.biometric.subprocess.run", side_effect=timeout):
            with self.assertRaises(biometric.BiometricOperationTimeout):
                biometric.run_biometric_operation("test_connection")

        self.assertFalse(biometric._BIOMETRIC_OPERATION_LOCK.locked())

    def test_polling_routes_remain_available_while_biometric_lock_is_held(self):
        self.assertTrue(biometric._BIOMETRIC_OPERATION_LOCK.acquire(blocking=False))
        try:
            with (
                patch("backend.routes.run_biometric_operation") as run_operation,
                patch("backend.biometric._load_sdk", side_effect=AssertionError("SDK must not load")),
            ):
                for path in (
                    "/api/dashboard",
                    "/api/attendance/today",
                    "/api/biometric/devices",
                    "/api/biometric/live-feed",
                ):
                    with self.subTest(path=path):
                        response = self.client.get(path)
                        self.assertEqual(response.status_code, 200, response.get_json())
                run_operation.assert_not_called()
        finally:
            biometric._BIOMETRIC_OPERATION_LOCK.release()

    def test_connected_sdk_serializes_whole_sessions(self):
        active_sessions = 0
        max_active_sessions = 0
        state_lock = threading.Lock()
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        sdk = type(
            "FakeSDK",
            (),
            {"_Disconnect": _FakeFunction(lambda *_args: None)},
        )()

        def run_session():
            nonlocal active_sessions, max_active_sessions
            with biometric._connected_sdk(config):
                with state_lock:
                    active_sessions += 1
                    max_active_sessions = max(max_active_sessions, active_sessions)
                time.sleep(0.03)
                with state_lock:
                    active_sessions -= 1

        with (
            patch("backend.biometric._load_sdk", return_value=sdk),
            patch("backend.biometric._oleaut32", return_value=object()),
            patch("backend.biometric.connect_tcpip", return_value=1),
            patch("backend.biometric._last_error_details", return_value=(1, 0, 0)),
            patch("backend.biometric._debug_connection"),
        ):
            threads = [threading.Thread(target=run_session) for _ in range(4)]
            for thread in threads:
                thread.start()
            for thread in threads:
                thread.join(timeout=2)

        self.assertTrue(all(not thread.is_alive() for thread in threads))
        self.assertEqual(max_active_sessions, 1)

    def test_event_probe_packs_ipv4_bytes_as_x86_long(self):
        packed_ip, ip_bytes = rs9n_probe._packed_ipv4("192.168.1.224")

        self.assertEqual(ip_bytes, b"\xc0\xa8\x01\xe0")
        self.assertEqual(
            packed_ip,
            ctypes.c_int32(int.from_bytes(ip_bytes, byteorder=sys.byteorder)).value,
        )

    def test_recent_attendance_endpoint_is_sqlite_only(self):
        today = datetime.now().astimezone().isoformat(timespec="seconds")
        yesterday = (date.today() - timedelta(days=1)).isoformat() + "T23:59:00+00:00"
        member = {"id": 4, "name": "Recent Member", "pending_due": 75}
        with database.transaction() as connection:
            database.save_record("members", member, connection)
            database.save_record(
                "attendance",
                {
                    "id": 1,
                    "member_id": member["id"],
                    "member_name": member["name"],
                    "biometric_uid": 2041,
                    "punch_time": today,
                    "device_name": "Realtime",
                    "method": "Fingerprint",
                    "result": "active",
                    "days_left": 30,
                },
                connection,
            )
            database.save_record(
                "attendance",
                {
                    "id": 2,
                    "member_id": member["id"],
                    "member_name": member["name"],
                    "biometric_uid": 2041,
                    "punch_time": yesterday,
                    "device_name": "Realtime",
                    "method": "Fingerprint",
                    "result": "active",
                    "days_left": 30,
                },
                connection,
            )

        with (
            patch("backend.routes.queue_attendance_sync") as queue_sync,
            patch("backend.routes.test_connection") as test_connection,
            patch("backend.routes.get_device_users") as get_device_users,
        ):
            response = self.client.get("/api/attendance/recent")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(len(response.get_json()), 1)
        self.assertEqual(response.get_json()[0]["member_name"], "Recent Member")
        self.assertEqual(response.get_json()[0]["pending_due"], 75)
        queue_sync.assert_not_called()
        test_connection.assert_not_called()
        get_device_users.assert_not_called()

    def test_manual_log_pull_is_queued_outside_the_request(self):
        with patch("backend.routes.queue_attendance_sync", return_value="job-123") as queue_sync:
            response = self.client.post("/api/biometric/devices/1/pull-logs")

        self.assertEqual(response.status_code, 202)
        self.assertEqual(
            response.get_json(),
            {"job_id": "job-123", "status": "queued"},
        )
        queue_sync.assert_called_once_with("192.168.1.224", 5005)

    def test_blank_communication_password_defaults_to_zero(self):
        with patch(
            "backend.biometric._settings",
            return_value={
                "biometric_ip": "192.168.1.224",
                "biometric_port": "",
                "biometric_machine_id": None,
                "biometric_comm_password": "",
            },
        ):
            config = biometric.get_device_config()

        self.assertEqual(
            config,
            {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0},
        )

    def test_shared_loader_uses_one_directory_and_altered_search_path(self):
        directory_handle = object()
        library = object()
        load_calls = []
        kernel32 = type(
            "FakeKernel32",
            (),
            {
                "LoadLibraryExW": _FakeFunction(
                    lambda *args: load_calls.append(args) or 1234
                ),
            },
        )()
        driver_dir = Path(self.temp_dir.name) / "drivers"
        dll_path = str((driver_dir / "SBXPCDLL.dll").resolve())

        def win_dll(name, **kwargs):
            return kernel32 if name == "kernel32" else library

        with (
            patch("backend.rs9n_sdk.os.add_dll_directory", return_value=directory_handle) as add_directory,
            patch("backend.rs9n_sdk.ctypes.WinDLL", side_effect=win_dll) as load_library,
        ):
            loaded_directory, loaded_library = biometric.load_sdk_dll(driver_dir)

        self.assertIs(loaded_directory, directory_handle)
        self.assertIs(loaded_library, library)
        add_directory.assert_called_once_with(str(driver_dir.resolve()))
        self.assertEqual(
            load_calls,
            [(dll_path, None, rs9n_sdk.LOAD_WITH_ALTERED_SEARCH_PATH)],
        )
        load_library.assert_any_call("kernel32", use_last_error=True)
        load_library.assert_any_call(
            dll_path,
            handle=1234,
            use_last_error=True,
        )

    def test_sdk_worker_dispatches_calls_on_a_dedicated_thread(self):
        worker = biometric._SdkWorker()
        caller_thread_id = threading.get_ident()
        try:
            sdk_thread_id = worker.call(threading.get_ident)
        finally:
            worker.shutdown()

        self.assertNotEqual(sdk_thread_id, caller_thread_id)

    def test_device_listing_uses_cached_status_without_tcp_probe(self):
        with (
            patch("backend.routes.cached_connection_status", return_value=None),
            patch("backend.routes.driver_status") as sdk_status,
            patch("backend.biometric.check_connectivity") as tcp_check,
        ):
            response = self.client.get("/api/biometric/devices")

        self.assertEqual(response.status_code, 200)
        terminal = next(
            device
            for device in response.get_json()
            if device["connection"] == "lan"
        )
        self.assertIsNone(terminal["online"])
        self.assertNotIn("driver_message", terminal)
        sdk_status.assert_not_called()
        tcp_check.assert_not_called()

    def test_expiry_checks_previously_blocked_users_in_one_inventory_read(self):
        expired_member = {
            "id": 9,
            "name": "Expired Member",
            "biometric_uid": 2009,
            "expiry_date": (date.today() - timedelta(days=1)).isoformat(),
            "access_blocked": True,
        }
        with database.transaction() as connection:
            for uid in range(1, 842):
                database.save_record("members", dict(expired_member, id=uid, biometric_uid=uid), connection)

        sdk = self.fake_user_sdk([(uid, 1, 0, 0, 0) for uid in range(1, 842)])
        with patch(
            "backend.biometric._invoke_biometric_worker",
            side_effect=lambda operation, args: biometric.disable_expired_users(**args),
        ) as invoke, patch("backend.biometric._connected_sdk") as connect:
            connect.return_value.__enter__.return_value = sdk
            self.assertEqual(database.expire_memberships(), 0)
        invoke.assert_called_once_with("disable_expired_users", {"biometric_user_ids": list(range(1, 842))})
        connect.assert_called_once()

    def test_expiry_batches_only_enabled_expired_slots_and_skips_renewals(self):
        calls = []
        sdk = self.fake_user_sdk([
            (1, 1, 0, 0, 0), (1, 1, 1, 0, 1), (1, 1, 1, 0, 1),
            (2, 1, 0, 0, 1), (3, 1, 0, 0, 1), (4, 1, 0, 0, 1),
        ])
        sdk._EnableUser = _FakeFunction(lambda *args: calls.append(args) or 1)
        with (
            patch("backend.biometric._connected_sdk") as connect,
            patch.object(database, "expired_blocked_uids", return_value={1, 3, 4}),
            patch.object(biometric, "EXPIRY_BATCH_SIZE", 1),
        ):
            connect.return_value.__enter__.return_value = sdk
            result = biometric.disable_expired_users([1, 2, 3])
        self.assertEqual(calls, [(1, 1, 1, 1, False)])
        self.assertEqual(result, {"ok": True, "remaining": [3], "failed": []})

    def test_set_user_access_calls_sdk_with_uid_and_enabled_flag(self):
        calls = []
        user_position = 0

        def get_user(_machine_id, *outputs):
            nonlocal user_position
            if user_position:
                return 0
            for output, value in zip(outputs, (2041, 2, 3, 0, 1)):
                ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = value
            user_position += 1
            return 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_ReadAllUserID": _FakeFunction(lambda *_args: 1),
                "_GetAllUserID": _FakeFunction(get_user),
                "_EnableUser": _FakeFunction(lambda *args: calls.append(args) or 1),
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.set_user_access(2041, False)

        self.assertTrue(result["ok"], result)
        self.assertEqual(calls, [(1, 2041, 2, 3, False)])

    def test_delete_user_from_device_deletes_every_matching_slot_and_restores_input(self):
        entries = [
            (9999, 2, 1, 0, 1),
            (2042, 1, 1, 0, 1),
            (9999, 3, 4, 0, 1),
        ]
        position = 0
        device_calls = []
        delete_calls = []

        def get_user(machine_id, *outputs):
            nonlocal position
            if position >= len(entries):
                return 0
            for output, value in zip(outputs, entries[position]):
                ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = value
            position += 1
            return 1

        def enable_device(machine_id, enabled):
            device_calls.append((machine_id, bool(enabled)))
            return 1

        def delete_enrollment(*args):
            delete_calls.append(args)
            return 1

        read_all = _FakeFunction(lambda *_args: 1)
        get_all = _FakeFunction(get_user)
        enable = _FakeFunction(enable_device)
        delete = _FakeFunction(delete_enrollment)
        sdk = type(
            "FakeSDK",
            (),
            {
                "_ReadAllUserID": read_all,
                "_GetAllUserID": get_all,
                "_EnableDevice": enable,
                "_DeleteEnrollData": delete,
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.delete_user_from_device(9999)

        self.assertTrue(result["ok"], result)
        self.assertEqual(result["removed"], 2)
        self.assertEqual(device_calls, [(1, False), (1, True)])
        self.assertEqual(delete_calls, [(1, 9999, 2, 1), (1, 9999, 3, 4)])
        self.assertEqual(read_all.argtypes, [biometric._LONG])
        self.assertEqual(
            get_all.argtypes,
            [biometric._LONG] + [ctypes.POINTER(biometric._LONG)] * 5,
        )
        self.assertEqual(enable.argtypes, [biometric._LONG, biometric._BOOL])
        self.assertEqual(delete.argtypes, [biometric._LONG] * 4)
        self.assertEqual(read_all.restype, biometric._BOOL)
        self.assertEqual(get_all.restype, biometric._BOOL)
        self.assertEqual(enable.restype, biometric._BOOL)
        self.assertEqual(delete.restype, biometric._BOOL)

    def test_delete_user_from_device_reports_sdk_error_and_restores_input(self):
        device_calls = []
        user_position = 0
        delete_position = 0
        entries = [(9999, 2, 1, 0, 1), (9999, 3, 4, 0, 1)]

        def last_error(_machine_id, output):
            ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = 73
            return 1

        def get_user(_machine_id, *outputs):
            nonlocal user_position
            if user_position >= len(entries):
                return 0
            for output, value in zip(outputs, entries[user_position]):
                ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = value
            user_position += 1
            return 1

        def enable_device(machine_id, enabled):
            device_calls.append(bool(enabled))
            return 1

        def delete_enrollment(*_args):
            nonlocal delete_position
            delete_position += 1
            return delete_position == 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_ReadAllUserID": _FakeFunction(lambda *_args: 1),
                "_GetAllUserID": _FakeFunction(get_user),
                "_EnableDevice": _FakeFunction(enable_device),
                "_DeleteEnrollData": _FakeFunction(delete_enrollment),
                "_GetLastError": _FakeFunction(last_error),
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.delete_user_from_device(9999)

        self.assertFalse(result["ok"])
        self.assertEqual(result["removed"], 1)
        self.assertIn("Removed 1 terminal enrollment slot(s) before failure", result["message"])
        self.assertIn("SDK error code 73", result["message"])
        self.assertEqual(device_calls, [False, True])

    def test_delete_user_from_device_reenables_terminal_when_disable_fails(self):
        device_calls = []

        def enable_device(machine_id, enabled):
            device_calls.append((machine_id, bool(enabled)))
            return bool(enabled)

        sdk = type(
            "FakeSDK",
            (),
            {
                "_EnableDevice": _FakeFunction(enable_device),
                "_GetLastError": _FakeFunction(lambda *_args: 0),
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.delete_user_from_device(9999)

        self.assertFalse(result["ok"])
        self.assertIn("could not disable terminal input", result["message"])
        self.assertEqual(device_calls, [(1, False), (1, True)])
        self.assertEqual(sdk._EnableDevice.argtypes, [biometric._LONG, biometric._BOOL])
        self.assertEqual(sdk._EnableDevice.restype, biometric._BOOL)

    def test_delete_user_from_device_fails_clearly_when_terminal_is_offline(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch(
                "backend.biometric._connected_sdk",
                side_effect=ConnectionError("Realtime SDK could not connect; terminal is offline."),
            ) as connect,
        ):
            result = biometric.delete_user_from_device(9999)

        self.assertFalse(result["ok"])
        self.assertIn("offline", result["message"])
        connect.assert_called_once_with(config)

    def test_device_user_lookup_reads_terminal_user_id_name_and_enabled_state(self):
        sdk = self.fake_user_sdk([(2042, 2, 1, 0, 1)])
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}

        @contextmanager
        def connected(_config):
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.get_device_users()

        self.assertTrue(result["ok"], result)
        self.assertEqual(
            result["users"],
            [{"uid": 2042, "name": "Terminal User", "fingerprints": None, "enabled": True}],
        )
        self.assertEqual(
            sdk._GetUserName1.argtypes,
            [biometric._LONG, biometric._LONG, ctypes.POINTER(ctypes.c_void_p)],
        )
        self.assertEqual(sdk._GetUserName1.restype, biometric._BOOL)

    def test_device_user_lookup_reports_offline_terminal(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch(
                "backend.biometric._connected_sdk",
                side_effect=ConnectionError("Realtime SDK could not connect; terminal is offline."),
            ) as connect,
        ):
            result = biometric.get_device_users()

        self.assertFalse(result["ok"])
        self.assertIn("offline", result["message"])
        connect.assert_called_once_with(config)

    def test_connection_and_clock_wrappers_call_declared_sdk_symbols(self):
        calls = []
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 19}

        def get_serial_number(_machine_id, output):
            pointer = biometric._oleaut32().SysAllocString("TESTSERIAL")
            ctypes.cast(output, ctypes.POINTER(ctypes.c_void_p)).contents.value = pointer
            return 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_SetDeviceTime": _FakeFunction(lambda machine: calls.append(machine) or 1),
                "_GetSerialNumber": _FakeFunction(get_serial_number),
            },
        )()

        @contextmanager
        def connected(current):
            self.assertEqual(current, config)
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            tested = biometric.test_connection()
            synced = biometric.sync_device_time()

        self.assertTrue(tested["connected"], tested)
        self.assertEqual(tested["serial_number"], "TESTSERIAL")
        self.assertEqual(
            sdk._GetSerialNumber.argtypes,
            [biometric._LONG, ctypes.POINTER(ctypes.c_void_p)],
        )
        self.assertEqual(sdk._GetSerialNumber.restype, biometric._BOOL)
        oleaut = biometric._oleaut32()
        self.assertEqual(oleaut.SysAllocString.argtypes, [ctypes.c_wchar_p])
        self.assertEqual(oleaut.SysAllocString.restype, ctypes.c_void_p)
        self.assertEqual(oleaut.SysFreeString.argtypes, [ctypes.c_void_p])
        self.assertIsNone(oleaut.SysFreeString.restype)
        self.assertTrue(synced["ok"], synced)
        self.assertEqual(calls, [1])
        self.assertEqual(sdk._SetDeviceTime.argtypes, [biometric._LONG])
        self.assertEqual(sdk._SetDeviceTime.restype, biometric._BOOL)

    def test_connected_sdk_uses_bstr_pointer_and_reports_native_failure_values(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        calls = []
        oleaut = biometric._oleaut32()

        def connect(machine_id, address_pointer, port, password):
            address = ctypes.cast(
                address_pointer,
                ctypes.POINTER(ctypes.c_void_p),
            ).contents.value
            calls.append((
                machine_id,
                ctypes.wstring_at(address, oleaut.SysStringLen(address)),
                port,
                password,
            ))
            return 0

        def last_error(_machine_id, output):
            ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = 73
            return 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_ConnectTcpip": _FakeFunction(connect),
                "_GetLastError": _FakeFunction(last_error),
                "_Disconnect": _FakeFunction(lambda *_args: None),
            },
        )()

        with patch("backend.biometric._load_sdk", return_value=sdk):
            with self.assertRaises(ConnectionError) as error:
                with biometric._connected_sdk(config):
                    self.fail("A failed native connect must not enter the context.")

        self.assertEqual(calls, [(1, "192.168.1.224", 5005, 0)])
        self.assertIn("_ConnectTcpip returned 0", str(error.exception))
        self.assertIn("_GetLastError returned 1; numeric code 73", str(error.exception))
        self.assertEqual(
            sdk._ConnectTcpip.argtypes,
            [biometric._LONG, ctypes.POINTER(ctypes.c_void_p), biometric._LONG, biometric._LONG],
        )
        self.assertEqual(sdk._ConnectTcpip.restype, biometric._BOOL)
        self.assertEqual(
            sdk._GetLastError.argtypes,
            [biometric._LONG, ctypes.POINTER(biometric._LONG)],
        )
        self.assertEqual(sdk._GetLastError.restype, biometric._BOOL)

    def test_connected_sdk_declares_and_calls_disconnect_as_void(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        disconnected = []

        def get_last_error(_machine_id, output):
            ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = 2
            return 1

        def get_serial_number(_machine_id, output):
            pointer = biometric._oleaut32().SysAllocString("TESTSERIAL")
            ctypes.cast(output, ctypes.POINTER(ctypes.c_void_p)).contents.value = pointer
            return 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_ConnectTcpip": _FakeFunction(lambda *_args: 1),
                "_GetLastError": _FakeFunction(get_last_error),
                "_GetSerialNumber": _FakeFunction(get_serial_number),
                "_Disconnect": _FakeFunction(lambda machine: disconnected.append(machine)),
            },
        )()

        with patch("backend.biometric._load_sdk", return_value=sdk):
            with biometric._connected_sdk(config) as connected:
                self.assertEqual(biometric._last_error(connected, 1), 2)
                self.assertEqual(
                    biometric._get_serial_number(connected, 1),
                    "TESTSERIAL",
                )

        self.assertEqual(disconnected, [1])
        self.assertEqual(sdk._Disconnect.argtypes, [biometric._LONG])
        self.assertIsNone(sdk._Disconnect.restype)

    def test_test_connection_does_not_run_a_tcp_precheck(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        sdk = type(
            "FakeSDK",
            (),
            {
                "_GetLastError": _FakeFunction(lambda *_args: 1),
                "_GetSerialNumber": _FakeFunction(
                    lambda _machine_id, _output: 0
                ),
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=False) as tcp_check,
            patch("backend.biometric._connected_sdk", side_effect=connected) as connect,
        ):
            result = biometric.test_connection()

        self.assertFalse(result["connected"])
        self.assertIn("serial number", result["message"])
        connect.assert_called_once_with(config)
        tcp_check.assert_not_called()

    def test_clock_sync_includes_native_sdk_error_code(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}

        def last_error(_machine, output):
            ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = 42
            return 1

        sdk = type(
            "FakeSDK",
            (),
            {
                "_SetDeviceTime": _FakeFunction(lambda *_args: 0),
                "_GetLastError": _FakeFunction(last_error),
            },
        )()

        @contextmanager
        def connected(_config):
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.sync_device_time()

        self.assertFalse(result["ok"])
        self.assertIn("SDK error code 42", result["message"])

    def test_user_access_refuses_unknown_terminal_uid(self):
        sdk = self.fake_user_sdk([])
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}

        @contextmanager
        def connected(_config):
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.set_user_access(9999, False)

        self.assertFalse(result["ok"])
        self.assertIn("was not found", result["message"])

    def test_backup_and_restore_round_trip_encrypted_sdk_template(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 19}
        sdk = self.fake_user_sdk([(2043, 2, 1, 0, 1)])

        def get_enroll_data(_machine, _uid, _emachine, _backup, privilege, variant, password):
            ctypes.cast(privilege, ctypes.POINTER(ctypes.c_int32)).contents.value = 7
            ctypes.cast(password, ctypes.POINTER(ctypes.c_int32)).contents.value = 8
            output = ctypes.cast(variant, ctypes.POINTER(biometric._Variant)).contents
            source = biometric._variant_from_record({
                "vartype": biometric._VT_ARRAY | biometric._VT_UI1,
                "lower_bound": 1,
                "count": 4,
                "data": "AQIDBA==",
            })
            output.vt = source.vt
            output.value.array = source.value.array
            source.vt = biometric._VT_EMPTY
            return 1

        sdk._GetEnrollData = _FakeFunction(get_enroll_data)

        @contextmanager
        def connected(_config):
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            backup = biometric.backup_fingerprint_template(2043)

        self.assertTrue(backup["ok"], backup)
        self.assertEqual(backup["template_count"], 1)
        records = biometric._unprotect_template_records(backup["encrypted_data"])
        self.assertEqual(
            records[0]["template"],
            {
                "vartype": biometric._VT_ARRAY | biometric._VT_UI1,
                "lower_bound": 1,
                "count": 4,
                "data": "AQIDBA==",
            },
        )
        restored_calls = []

        def set_enroll_data(machine, uid, emachine, backup_number, privilege, variant, password):
            value = ctypes.cast(variant, ctypes.POINTER(biometric._Variant)).contents
            restored_calls.append((
                machine,
                uid,
                emachine,
                backup_number,
                privilege,
                biometric._variant_to_record(value),
                password,
            ))
            return 1

        sdk._SetEnrollData = _FakeFunction(set_enroll_data)
        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            restore = biometric.restore_fingerprint_templates([
                {"uid": 2043, "encrypted_data": backup["encrypted_data"]}
            ])

        self.assertTrue(restore["ok"], restore)
        self.assertEqual(restore["restored"], 1)
        self.assertEqual(restore["restored_users"], 1)
        self.assertEqual(restored_calls[0][:5], (1, 2043, 2, 1, 7))
        self.assertEqual(restored_calls[0][5], records[0]["template"])
        self.assertEqual(restored_calls[0][6], 8)

    def test_template_backup_surfaces_native_sdk_error_code(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}
        sdk = self.fake_user_sdk([(2050, 1, 2, 0, 1)])

        def get_enroll_data(*_args):
            return 0

        def last_error(_machine, output):
            ctypes.cast(output, ctypes.POINTER(ctypes.c_int32)).contents.value = 73
            return 1

        sdk._GetEnrollData = _FakeFunction(get_enroll_data)
        sdk._GetLastError = _FakeFunction(last_error)

        @contextmanager
        def connected(_config):
            yield sdk

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
        ):
            result = biometric.backup_fingerprint_template(2050)

        self.assertFalse(result["ok"])
        self.assertIn("SDK error code 73", result["message"])

    def test_template_restore_reports_unprotect_failure(self):
        config = {"ip": "192.168.1.224", "port": 5005, "machine_id": 1, "password": 0}

        @contextmanager
        def connected(_config):
            yield type(
                "FakeSDK",
                (),
                {"_SetEnrollData": _FakeFunction(lambda *_args: self.fail("must not restore invalid data"))},
            )()

        with (
            patch("backend.biometric.get_device_config", return_value=config),
            patch("backend.biometric.check_connectivity", return_value=True),
            patch("backend.biometric._connected_sdk", connected),
            patch("backend.biometric._unprotect_template_records", side_effect=ValueError("bad vault data")),
        ):
            result = biometric.restore_fingerprint_templates([
                {"uid": 2051, "encrypted_data": b"invalid"}
            ])

        self.assertFalse(result["ok"])
        self.assertIn("bad vault data", result["message"])

    def test_device_users_endpoint_returns_terminal_inventory(self):
        with (
            patch(
                "backend.routes.get_device_users",
                return_value={
                    "ok": True,
                    "users": [{"uid": 2044, "name": "On Terminal", "fingerprints": None, "enabled": True}],
                },
            ) as get_users,
        ):
            response = self.client.get("/api/biometric/devices/1/users")

        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual(response.get_json()[0]["uid"], 2044)
        get_users.assert_called_once_with("192.168.1.224", 5005)

    def test_backup_endpoint_persists_encrypted_template_without_exposing_it(self):
        member = {"id": 16, "name": "Backed Up Member", "biometric_uid": 2046}
        with database.transaction() as connection:
            database.save_record("members", member, connection)

        with patch(
            "backend.routes.backup_fingerprint_template",
            return_value={
                "ok": True,
                "encrypted_data": b"dpapi-ciphertext",
                "template_count": 2,
                "message": "saved",
            },
        ):
            response = self.client.post("/api/biometric/backup/16")

        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertTrue(response.get_json()["fingerprint_backed_up"])
        with database.transaction() as connection:
            saved_member = database.get_record("members", 16, connection)
            saved_template = database.get_biometric_template(16, connection)
        self.assertTrue(saved_member["fingerprint_backed_up"])
        self.assertEqual(saved_template, b"dpapi-ciphertext")
        self.assertNotIn("encrypted_data", self.client.get("/api/members/16").get_json())

    def test_push_all_restores_only_active_unblocked_members_with_backups(self):
        members = [
            {
                "id": 17,
                "name": "Active",
                "biometric_uid": 2047,
                "expiry_date": (date.today() + timedelta(days=30)).isoformat(),
                "access_blocked": False,
                "frozen": False,
            },
            {
                "id": 18,
                "name": "Blocked",
                "biometric_uid": 2048,
                "expiry_date": (date.today() + timedelta(days=30)).isoformat(),
                "access_blocked": True,
                "frozen": False,
            },
        ]
        with database.transaction() as connection:
            for member in members:
                database.save_record("members", member, connection)
            database.save_biometric_template(17, b"ciphertext", connection)
            database.save_biometric_template(18, b"blocked-template", connection)

        with patch(
            "backend.routes.restore_fingerprint_templates",
            return_value={
                "ok": True,
                "restored": 1,
                "restored_users": 1,
                "message": "restored",
            },
        ) as restore:
            response = self.client.post("/api/biometric/devices/1/push-all-active")

        self.assertEqual(response.status_code, 200, response.get_json())
        self.assertEqual(response.get_json()["pushed"], 1)
        self.assertEqual(response.get_json()["skipped"], 0)
        templates = restore.call_args.args[0]
        self.assertEqual([item["uid"] for item in templates], [2047])
        with database.transaction() as connection:
            self.assertTrue(database.get_record("members", 18, connection)["access_blocked"])

    def test_driver_status_reports_missing_transitive_dll(self):
        with tempfile.TemporaryDirectory() as drivers:
            for name in ("SBXPCDLL.dll", "SBPCCOMM.dll", "SBXPC.ocx"):
                (Path(drivers) / name).write_bytes(b"")
            with (
                patch("backend.biometric.DRIVER_DIR", Path(drivers)),
                patch("backend.biometric.platform.architecture", return_value=("32bit", "WindowsPE")),
            ):
                status = biometric.driver_status()

        self.assertFalse(status["ready"])
        self.assertIn("GEN_FONT.dll", status["message"])
        self.assertIn("not an independent fallback", status["message"])

    def test_remote_enroll_reports_sdk_header_limitation(self):
        with database.transaction() as connection:
            database.save_record(
                "members",
                {"id": 12, "name": "Test Member", "biometric_uid": 2012},
                connection,
            )

        response = self.client.post(
            "/api/biometric/enroll/12",
            json={"device_id": 1, "finger_slot": "Right Index"},
        )

        self.assertEqual(response.status_code, 501)
        self.assertIn("Enroll this numeric Biometric ID directly", response.get_json()["error"])

    def test_due_clearance_reenables_an_active_member(self):
        member = {
            "id": 13,
            "name": "Due Member",
            "phone": "0000000004",
            "biometric_uid": 2013,
            "plan": "Monthly",
            "plan_mode": "plan",
            "plan_price": 1500,
            "total_amount": 1500,
            "pending_due": 100,
            "expiry_date": (date.today() + timedelta(days=30)).isoformat(),
            "access_blocked": True,
            "frozen": False,
        }
        with database.transaction() as connection:
            database.save_record("members", member, connection)

        with patch(
            "backend.routes.set_user_access",
            return_value={"ok": True, "message": "enabled"},
        ) as enable:
            response = self.client.post(
                "/api/payments",
                json={
                    "member_id": member["id"],
                    "kind": "due",
                    "amount_paid": 100,
                    "mode": "Cash",
                    "payment_date": date.today().isoformat(),
                },
            )

        self.assertEqual(response.status_code, 201, response.get_json())
        enable.assert_called_once_with(member["biometric_uid"], True)


if __name__ == "__main__":
    unittest.main()
