import ctypes
import logging
import logging.handlers
import os
import socketserver
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request

os.environ.setdefault(
    "WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS",
    "--use-fake-ui-for-media-stream",
)

import webview
from flask import Flask, jsonify, request, send_from_directory
from flask_cors import CORS
from werkzeug.serving import make_server

from backend import database
from backend.routes import api_blueprint

HOST = "127.0.0.1"
PORT = 5000
logger = logging.getLogger("kasratdesk")
RESOURCE_DIR = getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(__file__)))


def find_frontend_dir():
    candidates = (
        os.path.join(RESOURCE_DIR, "frontend", ".output", "public"),
        os.path.join(RESOURCE_DIR, "frontend", "dist", "client"),
        os.path.join(RESOURCE_DIR, "frontend", "dist"),
        os.path.join(os.path.dirname(os.path.abspath(__file__)), "frontend", ".output", "public"),
    )
    for candidate in candidates:
        if os.path.isfile(os.path.join(candidate, "index.html")):
            logger.info("Serving frontend from %s", candidate)
            return candidate
    raise FileNotFoundError(
        "Built frontend index.html not found. Run npm run build in the frontend directory."
    )


FRONTEND_DIR = find_frontend_dir()
app = Flask(__name__, static_folder=None)
CORS(app)
app.register_blueprint(api_blueprint)


@app.route("/", defaults={"path": ""})
@app.route("/<path:path>")
def serve_frontend(path):
    if path == "api" or path.startswith("api/"):
        return jsonify({"error": "Not found"}), 404
    if path:
        candidate = os.path.join(FRONTEND_DIR, path)
        if os.path.isfile(candidate):
            return send_from_directory(FRONTEND_DIR, path)
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.errorhandler(404)
def handle_not_found(error):
    if request.path == "/api" or request.path.startswith("/api/"):
        return jsonify({"error": "Not found"}), 404
    return send_from_directory(FRONTEND_DIR, "index.html")


@app.errorhandler(405)
def handle_method_not_allowed(error):
    if request.path == "/api" or request.path.startswith("/api/"):
        return jsonify({"error": "Method not allowed"}), 405
    return jsonify({"error": "Method not allowed"}), 405


@app.errorhandler(Exception)
def handle_unexpected_error(error):
    logger.exception("Unhandled request error", exc_info=error)
    return jsonify({"error": "Internal server error"}), 500


def _expiry_worker():
    from backend.biometric import BiometricOperationBusy

    while True:
        try:
            database.expire_memberships()
        except BiometricOperationBusy:
            # Re-read current memberships after yielding to a manual command.
            time.sleep(3)
            continue
        except (OSError, RuntimeError, sqlite3.Error):
            logger.exception("Membership expiry update failed")
            time.sleep(60)
            continue
        time.sleep(3600)


def _show_startup_error(message):
    logger.error(message)
    if sys.platform == "win32":
        try:
            ctypes.windll.user32.MessageBoxW(None, message, "KasratDesk could not start", 0x10)
        except (AttributeError, OSError):
            pass


def _serve_local_api(server, stop):
    while not stop.is_set():
        try:
            # Werkzeug closes the listener on exit. Keep it until explicit shutdown.
            socketserver.BaseServer.serve_forever(server)
        except Exception:
            logger.exception("Local API listener failed")
        if not stop.is_set():
            logger.warning("Local API listener stopped unexpectedly, restarting")
            stop.wait(1)


def start_local_server():
    try:
        server = make_server(HOST, PORT, app, threaded=True)
    except (OSError, SystemExit) as error:
        raise RuntimeError(
            "KasratDesk could not start its local server on {}:{}. "
            "The port may already be in use; close the other application and try again.".format(HOST, PORT)
        ) from error
    stop = threading.Event()
    thread = threading.Thread(
        target=_serve_local_api, args=(server, stop), name="KasratDesk Flask", daemon=True
    )
    thread.start()

    deadline = time.monotonic() + 10
    health_url = "http://{}:{}/api/health".format(HOST, PORT)
    while time.monotonic() < deadline:
        if not thread.is_alive():
            server.server_close()
            raise RuntimeError("KasratDesk's local server stopped before it became ready.")
        try:
            with urllib.request.urlopen(health_url, timeout=0.5) as response:
                if response.status == 200:
                    return server, stop, thread
        except (urllib.error.URLError, TimeoutError, OSError):
            time.sleep(0.1)
    stop.set()
    if thread.is_alive():
        server.shutdown()
    server.server_close()
    raise RuntimeError("KasratDesk's local API did not become ready within 10 seconds.")


def main():
    auto_sync_stop = threading.Event()
    try:
        database.initialize()
        log_handler = logging.handlers.RotatingFileHandler(
            database.APP_DATA_DIR / "engine.log", maxBytes=500000, backupCount=2, encoding="utf-8"
        )
        log_handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        logger.addHandler(log_handler)
        logger.setLevel(logging.INFO)
        server, server_stop, server_thread = start_local_server()
        logger.info("Local API ready")
        expiry_thread = threading.Thread(
            target=_expiry_worker, name="KasratDesk membership expiry", daemon=True
        )
        expiry_thread.start()
        from backend.biometric import auto_sync_worker

        attendance_sync_thread = threading.Thread(
            target=auto_sync_worker,
            args=(auto_sync_stop,),
            name="KasratDesk attendance auto-sync",
            daemon=True,
        )
        attendance_sync_thread.start()
    except (FileNotFoundError, OSError, RuntimeError, sqlite3.Error) as error:
        _show_startup_error(str(error))
        raise SystemExit(1) from error

    try:
        webview.settings["ALLOW_DOWNLOADS"] = True
        webview.create_window(
            "KasratDesk Gym Manager",
            "http://{}:{}".format(HOST, PORT),
            width=1280,
            height=800,
        )
        webview.start()
    finally:
        auto_sync_stop.set()
        attendance_sync_thread.join(timeout=5)
        server_stop.set()
        if server_thread.is_alive():
            server.shutdown()
        server_thread.join(timeout=2)
        server.server_close()
        logger.info("Local API closed")


if __name__ == "__main__":
    main()
