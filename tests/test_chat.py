"""Chat between helpers and admin, chat reset, demo mode and password change."""
import psycopg
from playwright.sync_api import sync_playwright

from common import App, finish, log_in, ok, open_admin, start_database

UNREAD = "#chat-unread:not([hidden])"
MESSAGE = ".chat-message"


def send(page, text):
    page.fill("#chat-input", text)
    page.click("#chat-send")


db, server = start_database()
with sync_playwright() as playwright:
    app = App(playwright, db)

    anna, bo, nameless = app.open(), app.open(), app.open()
    ok("chat hidden before login", not anna.is_visible("#chat-button"))
    log_in(anna, "Anna")
    log_in(bo, "Bo <b>x</b>")
    log_in(nameless)

    # Helpers
    anna.click("#chat-button")
    send(anna, "Hej <img src=x onerror=alert(1)>")
    anna.wait_for_selector(MESSAGE + ".mine")
    bo.wait_for_selector(UNREAD, timeout=15000)
    ok("unread count", bo.inner_text("#chat-unread") == "1")
    bo.click("#chat-button")
    bo.wait_for_selector(MESSAGE)
    ok("opening the chat clears unread", not bo.is_visible("#chat-unread"))
    send(bo, "Jeg tager Skærbæk")
    anna.wait_for_selector(MESSAGE + ":not(.mine)")
    texts = anna.locator(MESSAGE).all_inner_texts()
    ok(
        "sender names",
        len(texts) == 2
        and texts[0].startswith("Anna (dig)")
        and texts[1].startswith("Bo <b>x</b>"),
    )
    ok(
        "HTML shown as text",
        anna.locator("#chat-messages img, #chat-messages b b").count() == 0,
    )
    nameless.click("#chat-button")
    send(nameless, "uden navn")
    nameless.wait_for_selector("#chat-dialog", state="hidden")
    ok("name required", "Indtast dit navn først." in app.messages)

    # Admin, without being logged in as a helper
    for call in (
        "select reset_chat('forkert1')",
        "select admin_send_message('forkert1', 'x')",
        "select * from admin_list_messages(null)",
    ):
        try:
            db.execute(call)
            refused = False
        except psycopg.errors.RaiseException:
            refused = True
        ok(f"wrong PIN refused: {call}", refused)
    admin = app.open()
    open_admin(admin)
    admin.wait_for_selector(UNREAD)
    admin.click("#chat-button")
    ok("admin sees messages", admin.locator(MESSAGE).count() == 2)
    send(admin, "Husk refleksvest")
    anna.wait_for_selector(MESSAGE + " >> text=Husk refleksvest")
    text = anna.locator(MESSAGE).last.inner_text()
    ok("admin writes as Admin", text.startswith("Admin") and "(dig)" not in text)

    # Reset
    admin.click("#chat-close")
    admin.click("#reset-chat")
    anna.wait_for_selector("#chat-messages >> text=Ingen beskeder endnu")
    ok("reset reaches open phones", anna.locator(MESSAGE).count() == 0)
    bo.click("#chat-close")
    send(anna, "efter reset")
    bo.wait_for_selector(UNREAD, timeout=15000)
    ok("unread count after reset", bo.inner_text("#chat-unread") == "1")

    bo.fill("#worker-name", " admin ")
    bo.click("#chat-button")
    send(bo, "falsk")
    bo.wait_for_selector("#chat-error >> text=reserveret")
    ok("helpers cannot write as Admin", anna.locator(MESSAGE).count() == 1)

    # The same phone switches between admin and helper
    admin.click("#close-admin")
    admin.wait_for_selector("#login-section:not([hidden])")
    ok("closing admin shows login", not admin.is_visible("#chat-button"))
    log_in(admin)
    open_admin(admin)
    admin.click("#chat-button")
    send(admin, "igen")
    admin.wait_for_selector(MESSAGE + ".mine")
    admin.click("#chat-close")
    admin.click("#close-admin")
    admin.wait_for_selector("#worker-section:not([hidden])")
    admin.click("#chat-button")
    admin.wait_for_selector(MESSAGE + " >> text=igen")
    ok(
        "admin's messages are not the helper's own",
        admin.locator(MESSAGE + ".mine").count() == 0,
    )

    # Demo mode: no database configured
    demo = app.open()
    demo.context.route(
        "**/config.js*",
        lambda route: route.fulfill(
            body="window.APP_CONFIG = {}", content_type="text/javascript"
        ),
    )
    demo.reload()
    open_admin(demo, "1")
    demo.click("#chat-button")
    send(demo, "demo")
    demo.wait_for_selector(MESSAGE + ".mine")
    demo.click("#chat-close")
    demo.click("#reset-chat")
    ok("demo mode", demo.locator(MESSAGE).count() == 0)

    # Changing the shared password
    db.execute("reset role")
    db.execute("update private.admin_settings set user_password = 'ny'")
    db.execute("set role anon")
    anna.wait_for_selector("#login-section:not([hidden])")
    ok("password change logs out", not anna.is_visible("#chat-button"))

    app.close()
finish(db, server)
