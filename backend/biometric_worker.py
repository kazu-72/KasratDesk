import json
import sys

from backend import biometric


_OPERATIONS = {
    "test_connection": biometric.test_connection,
    "sync_device_time": biometric.sync_device_time,
    "set_user_access": biometric.set_user_access,
    "disable_expired_users": biometric.disable_expired_users,
    "get_device_users": biometric.get_device_users,
    "backup_fingerprint_template": biometric.backup_fingerprint_template,
    "restore_fingerprint_templates": biometric.restore_fingerprint_templates,
    "sync_attendance_logs": biometric.sync_attendance_logs,
    "delete_user_from_device": biometric.delete_user_from_device,
}


def main():
    try:
        request = json.loads(sys.stdin.read())
        operation = request["operation"]
        function = _OPERATIONS[operation]
        arguments = biometric._worker_restore_json_value(request["arguments"])
        if not isinstance(arguments, dict):
            raise TypeError("Worker arguments must be an object.")
    except (KeyError, TypeError, ValueError) as error:
        sys.stderr.write("Invalid biometric worker request: {}\n".format(error))
        return 2

    result = function(**arguments)
    sys.stdout.write(
        json.dumps(
            {"result": biometric._worker_json_value(result)},
            separators=(",", ":"),
        )
    )
    sys.stdout.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
