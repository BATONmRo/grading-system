"""Disposable real HTTP/SQLite service for browser tests; no API stubs."""
import sys
import tempfile
from pathlib import Path
from wsgiref.simple_server import make_server

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
from server.app import Application
from server.store import Store
from run import ThreadedServer, QuietHandler

with tempfile.TemporaryDirectory() as directory:
    store = Store(Path(directory) / 'grading.sqlite3')
    store.set_admin('admin', 'Browser-test-password-2026')
    app = Application(store)
    with make_server('127.0.0.1', 0, app, server_class=ThreadedServer, handler_class=QuietHandler) as server:
        app.public_url = 'http://127.0.0.1:' + str(server.server_port)
        print(app.public_url, flush=True)
        server.serve_forever()
