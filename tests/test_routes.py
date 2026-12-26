"""Route functions in schema.sql, called directly as the anon role."""
import threading

import psycopg

from common import PASSWORD, PIN, finish, ok, start_database

ANNA, BO = "a" * 36, "b" * 36
NOT_YOURS = "Ruten er ikke længere din"
BAD_PIN = "Ugyldig administrator-PIN"

db, server = start_database()


def query(sql, *params):
    return db.execute(sql, params).fetchall()


def error(sql, *params):
    """The error message, or None if the call succeeded."""
    try:
        query(sql, *params)
    except psycopg.Error as e:
        return e.diag.message_primary


def helper_view(worker=ANNA):
    rows = query("select * from list_assignments(%s, %s)", PASSWORD, worker)
    return {row["road_id"]: row for row in rows}


def admin_view():
    rows = query("select * from admin_list_assignments(%s)", PIN)
    return {row["road_id"]: row for row in rows}


def claim(road, worker, password=PASSWORD):
    return error("select * from claim_road(%s, %s, %s, 'Navn')", password, road, worker)


def complete(road, worker):
    return error("select complete_road(%s, %s, %s)", PASSWORD, road, worker)


def release(road, worker):
    return error("select release_road(%s, %s, %s)", PASSWORD, road, worker)


def move(worker, lat, lng):
    return error("select update_position(%s, %s, %s, %s)", PASSWORD, worker, lat, lng)


def admin_set(road, status, name="Anna", pin=PIN):
    return error(
        "select set_admin_road_status(%s, %s, %s, %s)", pin, road, status, name
    )


# Access
for table in ("road_assignments", "chat_messages", "private.admin_settings"):
    message = error(f"select * from {table}") or ""
    ok(f"no direct access to {table}", "permission denied" in message)
ok("wrong password rejected", claim(1, ANNA, "forkert") == "Forkert adgangskode")
ok("short helper id rejected", claim(1, "short") == "Ugyldig bruger")
ok("helper id 'admin' rejected", claim(1, "admin") == "Ugyldig bruger")

# Claim
ok("claim", claim(1, ANNA) is None and helper_view()[1]["is_mine"])
ok("claim again by the same helper", claim(1, ANNA) is None)
ok("second helper refused", claim(1, BO) == "Ruten er allerede valgt")
ok("not mine for the second helper", not helper_view(BO)[1]["is_mine"])
ok(
    "helpers see no ids or positions",
    not {"worker_id", "last_lat", "last_lng"} & set(helper_view()[1]),
)

# Position, complete and release
move(ANNA, 55.5, 9.6)
ok("admin sees the position", admin_view()[1]["last_lat"] == 55.5)
ok("others cannot complete", complete(1, BO) == NOT_YOURS)
release(1, BO)
ok("others cannot release", 1 in helper_view())
complete(1, ANNA)
row = admin_view()[1]
ok("complete", row["status"] == "completed" and row["completed_at"] is not None)
ok("complete keeps the last position", row["last_lat"] == 55.5)
release(1, ANNA)
ok("completed road cannot be released", 1 in helper_view())
move(ANNA, 1, 1)
ok("no position after completion", admin_view()[1]["last_lat"] == 55.5)
claim(2, ANNA)
release(2, ANNA)
ok("release", 2 not in helper_view())

# Admin
ok("admin: wrong PIN", admin_set(3, "claimed", pin="forkert1") == BAD_PIN)
ok("admin: unknown status", admin_set(3, "xyz") == "Ugyldig rute-status")
admin_set(3, "claimed")
ok("admin's road belongs to no helper", complete(3, ANNA) == NOT_YOURS)
claim(4, ANNA)
admin_set(4, "completed")
ok("admin change keeps the owner", helper_view()[4]["is_mine"])
admin_set(4, "available")
ok("admin frees a road", 4 not in helper_view())
ok("reset: wrong PIN", error("select reset_all_roads('forkert1')") == BAD_PIN)
query("select reset_all_roads(%s)", PIN)
ok("reset", not helper_view())

# 20 helpers claim the same road at the same moment
connections = [psycopg.connect(server.get_uri(), autocommit=True) for _ in range(20)]
barrier = threading.Barrier(len(connections))
winners = []


def race(number, connection):
    barrier.wait()
    try:
        connection.execute(
            "select * from claim_road(%s, 7, %s, 'Navn')", (PASSWORD, f"{number:036d}")
        )
        winners.append(number)
    except psycopg.errors.RaiseException:
        pass


threads = [threading.Thread(target=race, args=item) for item in enumerate(connections)]
for thread in threads:
    thread.start()
for thread in threads:
    thread.join()
for connection in connections:
    connection.close()
ok("race: exactly one of 20 wins", len(winners) == 1)

finish(db, server)
