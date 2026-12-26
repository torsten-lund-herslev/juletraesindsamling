"""Shared setup: a throwaway PostgreSQL with schema.sql, and the app in Edge.

The live Supabase database is never used: every /rest/v1/ call the browser makes
is answered by the local database. The password and PIN below are test values.
"""
import functools
import http.server
import json
import os
import pathlib
import sys
import tempfile
import threading

import pgserver
import psycopg
from psycopg.rows import dict_row

ROOT = pathlib.Path(__file__).resolve().parent.parent
PIN = "12345678"
PASSWORD = "jul"

sys.stdout.reconfigure(encoding="utf-8")
_tmp = tempfile.TemporaryDirectory(ignore_cleanup_errors=True)
_failed = []


def ok(name, condition):
    print("PASS" if condition else "FAIL", name)
    if not condition:
        _failed.append(name)


def finish(db, server):
    db.close()
    server.cleanup()
    print("FAILED: " + ", ".join(_failed) if _failed else "ALL OK")
    sys.exit(1 if _failed else 0)


def start_database():
    """Returns (connection acting as the anon role, server)."""
    server = pgserver.get_server(_tmp.name + "/pgdata")
    db = psycopg.connect(server.get_uri(), autocommit=True, row_factory=dict_row)
    for role in ("anon", "authenticated"):
        db.execute(f"create role {role}")
    sql = (ROOT / "supabase/schema.sql").read_text(encoding="utf-8")
    db.execute(sql)
    db.execute(sql)  # must be safe to run again
    db.execute(
        "insert into private.admin_settings (pin, user_password) values (%s, %s)",
        (PIN, PASSWORD),
    )
    db.execute("set role anon")
    return db, server


def serve_app():
    class Handler(http.server.SimpleHTTPRequestHandler):
        def log_message(self, *args):
            pass

    server = http.server.ThreadingHTTPServer(
        ("127.0.0.1", 0), functools.partial(Handler, directory=str(ROOT))
    )
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return f"http://127.0.0.1:{server.server_port}/"


def fake_api(db, calls):
    """Answers the app's Supabase calls from the local database."""

    def handle(route):
        name = route.request.url.split("/rpc/")[1]
        params = json.loads(route.request.post_data)
        calls.append(name)
        arguments = ",".join(f"{key} => %s" for key in params)
        try:
            rows = db.execute(
                f"select * from public.{name}({arguments})", list(params.values())
            ).fetchall()
            status, body = 200, rows[0][name] if name.startswith("verify") else rows
        except psycopg.Error as error:
            status, body = 400, {"message": error.diag.message_primary}
        route.fulfill(
            status=status,
            content_type="application/json",
            body=json.dumps(body, default=str),
        )

    return handle


class App:
    """Edge (or WebKit, if TEST_BROWSER=webkit) running the app, with every database call sent to the local database."""

    def __init__(self, playwright, db):
        self.url = serve_app()
        self.calls = []  # names of the database functions the app has called
        self.messages = []  # alert and confirm texts, all accepted
        self._api = fake_api(db, self.calls)
        if os.environ.get("TEST_BROWSER") == "webkit":
            self._browser = playwright.webkit.launch()
        else:
            self._browser = playwright.chromium.launch(channel="msedge")

    def close(self):
        self._browser.close()

    def open(self, fast_timers=False, **options):
        """A new phone: separate storage, not logged in.

        fast_timers runs the app's repeating timers 10 times faster.
        """
        context = self._browser.new_context(
            **{"viewport": {"width": 390, "height": 780}, **options},
            service_workers="block",
        )
        context.set_default_timeout(8000)
        context.route("**/rest/v1/**", self._api)
        page = context.new_page()
        page.on("pageerror", lambda error: ok(f"no script error: {error}", False))
        page.on("dialog", self._accept)
        # As older browsers: opening a dialog twice is an error.
        context.add_init_script(
            "const show = HTMLDialogElement.prototype.showModal;"
            "HTMLDialogElement.prototype.showModal = function () {"
            "  if (this.open) throw new Error('dialog is already open');"
            "  return show.call(this);"
            "};"
        )
        if fast_timers:
            context.add_init_script(
                "const repeat = window.setInterval;"
                "window.setInterval = (run, ms) => repeat(run, ms / 10);"
            )
        page.goto(self.url)
        return page

    def _accept(self, dialog):
        self.messages.append(dialog.message)
        dialog.accept()


def log_in(page, name=""):
    page.fill("#login-password", PASSWORD)
    page.click("#login-form button")
    page.wait_for_selector("#worker-section:not([hidden])")
    if name:
        page.fill("#worker-name", name)


def open_admin(page, pin=PIN):
    page.click("#admin-button")
    page.fill("#pin-input", pin)
    page.click("#pin-submit")
    page.wait_for_selector("#admin-section:not([hidden])")
