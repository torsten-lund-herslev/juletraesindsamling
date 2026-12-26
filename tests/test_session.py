"""PIN dialog, logout button, GPS and the 4 hour limit. GPS is simulated."""
from playwright.sync_api import sync_playwright

from common import PIN, App, finish, log_in, ok, open_admin, start_database

MINUTE = 60 * 1000
LIMIT = 4 * 60 * MINUTE
LOGIN = "#login-section:not([hidden])"
HELPER = "#worker-section:not([hidden])"
AUTO_LOGOUT = "#login-error >> text=automatisk"

latitude = 55.5


def stored(page, key):
    return page.evaluate("key => localStorage.getItem('juletrae-' + key)", key)


def age_login(page, milliseconds):
    page.evaluate(
        "ms => localStorage.setItem('juletrae-login-time', Date.now() - ms)",
        milliseconds,
    )


def sends_position(page, wait=8000):
    """Drives and reports whether a new position reached the database.

    WebKit stops reporting after a reload, so allow time for the app's timer to
    start GPS again.
    """
    global latitude
    start = latitude
    for _ in range(wait // 500):
        latitude += 0.0001
        page.context.set_geolocation({"latitude": latitude, "longitude": 9.61})
        # Skip the 20 second pause between updates and the 25 second GPS limit.
        page.evaluate("lastGpsSent = 0; lastFix = Math.min(lastFix, Date.now() - 24000)")
        page.wait_for_timeout(500)
        rows = db.execute("select * from admin_list_assignments(%s)", (PIN,)).fetchall()
        if any((row["last_lat"] or 0) > start for row in rows):
            return True
    return False


def choose_road(page, name):
    page.select_option("#status-filter", "available")
    page.locator(".road", has_text=name).first.click()
    page.click("[data-claim]")
    page.wait_for_selector("#complete-button:visible")
    page.click("#road-dialog button[value=cancel]")


db, server = start_database()
with sync_playwright() as playwright:
    app = App(playwright, db)
    page = app.open(
        fast_timers=True,
        viewport={"width": 360, "height": 780},
        geolocation={"latitude": latitude, "longitude": 9.6},
        permissions=["geolocation"],
    )
    log_in(page, "Anna")
    choose_road(page, "Druehaven")
    ok("position sent while driving", sends_position(page))
    helper_id = stored(page, "worker-id")

    # PIN dialog
    page.click("#admin-button")
    ok("PIN is masked", page.get_attribute("#pin-input", "type") == "password")
    page.fill("#pin-input", "forkert1")
    page.press("#pin-input", "Enter")
    page.wait_for_selector("#pin-error >> text=Forkert PIN")
    ok("wrong PIN refused", not page.is_visible("#admin-section"))
    page.click("#pin-cancel")
    # The close event, which clears the field, fires just after the dialog closes.
    page.wait_for_timeout(200)
    ok("cancel clears the PIN", page.input_value("#pin-input") == "")
    open_admin(page)
    ok("PIN opens admin", page.input_value("#pin-input") == "")
    box = page.locator("#logout-button").bounding_box()
    ok("logout button fits a 360 px screen", box["x"] + box["width"] <= 360)
    page.click("#close-admin")
    page.wait_for_selector(HELPER)

    # Automatic logout. The app checks every 10 seconds, here every second.
    age_login(page, LIMIT - MINUTE)
    page.wait_for_timeout(2500)
    ok("still logged in after 3 h 59 min", page.is_visible(HELPER))
    page.evaluate("localStorage.removeItem('juletrae-login-time')")
    page.reload()
    page.wait_for_selector(HELPER)
    ok("login without a time gets one", bool(stored(page, "login-time")))
    ok("position sent after a reload", sends_position(page))

    age_login(page, LIMIT)
    page.wait_for_selector(AUTO_LOGOUT, timeout=13000)
    ok("automatic logout after 4 hours", page.is_visible(LOGIN))
    ok("password deleted", stored(page, "password") is None)
    ok("helper id kept", stored(page, "worker-id") == helper_id)
    ok("no position after automatic logout", not sends_position(page, 3000))

    log_in(page)
    page.select_option("#status-filter", "mine")
    page.wait_for_selector(".road.mine")
    ok("the route is still theirs", page.locator(".road.mine").count() == 1)
    age_login(page, LIMIT)
    page.reload()
    page.wait_for_selector(AUTO_LOGOUT)
    ok("expired while the app was closed", stored(page, "password") is None)

    # Logout button, with the app open in two tabs
    log_in(page)
    page.wait_for_selector(".road")
    page.wait_for_timeout(500)
    ok("position sent after a new login", sends_position(page))
    other_tab = page.context.new_page()
    other_tab.goto(app.url)
    other_tab.wait_for_selector(HELPER)
    app.messages.clear()
    page.click("#logout-button")
    page.wait_for_selector(LOGIN)
    ok("warns about routes in progress", "Du har 1 rute i gang" in app.messages[0])
    other_tab.wait_for_selector(LOGIN)
    ok("the other tab is logged out", stored(other_tab, "password") is None)
    keys = page.evaluate(
        "Object.keys(localStorage).filter((key) => key.startsWith('juletrae-'))"
    )
    ok(
        "everything cleared, new helper id",
        keys == ["juletrae-worker-id"] and stored(page, "worker-id") != helper_id,
    )
    ok("no position after logout", not sends_position(page, 3000))
    rows = db.execute("select * from admin_list_assignments(%s)", (PIN,)).fetchall()
    ok("routes released on logout", not rows)

    # Log in again and choose a route
    log_in(page, "Anna")
    choose_road(page, "Rosenhaven")
    ok("position sent after logging in again", sends_position(page))
    open_admin(page)
    app.messages.clear()
    page.click("#logout-button")  # from admin
    page.wait_for_selector(LOGIN)
    ok("warns from admin too", "Du har 1 rute i gang" in app.messages[0])
    rows = db.execute("select * from admin_list_assignments(%s)", (PIN,)).fetchall()
    ok("routes released from admin too", not rows)

    # Admin without a helper login has its own limit
    open_admin(page, PIN)
    page.evaluate("ms => { adminSince = Date.now() - ms; }", LIMIT)
    page.wait_for_selector(LOGIN, timeout=13000)
    ok("admin is logged out after 4 hours", page.evaluate("adminPin") is None)

    # A phone that refuses to share its position
    denied = app.open(permissions=[])
    denied.evaluate(
        "() => { navigator.geolocation.watchPosition = (ok, fail) => {"
        "  setTimeout(() => fail({ code: 1, PERMISSION_DENIED: 1 }), 0); return 1; }; }"
    )
    log_in(denied, "Bo")
    choose_road(denied, "Blomsterhaven")
    denied.wait_for_selector("#gps-status >> text=ikke adgang")
    ok("tells the helper when location is refused", True)

    app.close()
finish(db, server)
