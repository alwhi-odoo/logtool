"""The whole server's workers and events (olp.Load): peak, busy time, worker count, events, the workers panel.
"""

from __future__ import annotations

import json
from urllib.parse import quote

from support import analyze, case, detail, upload


def _req(t, pid, secs, db="mydb", ip="10.0.0.1"):
    return ('2026-09-14 13:%s,000 %d INFO %s werkzeug: %s - - [14/Sep/2026 13:%s] '
            '"POST /web/dataset/call_kw/sale.order/read HTTP/1.1" 200 - 5 0.0 %s\n' % (t, pid, db, ip, t, secs))


SRV = "2026-09-14 13:%s,000 1 %s ? odoo.service.server: %s\n"
LOAD_LOG = (
    SRV % ("00:00", "INFO", "HTTP service (werkzeug) running on 0.0.0.0:8069")
    + "2026-09-14 13:00:01,000 11 INFO mydb odoo.modules.registry: Registry loaded in 1.20s\n"
    # 13:01: three workers, all three busy at 13:01:08 (two in mydb, one in otherdb)
    + _req("01:10", 11, "4.0") + _req("01:09", 12, "2.0") + _req("01:08", 13, "1.0", db="otherdb")
    + _req("01:30", 11, "0.5")
    # a cron worker: not one of the HTTP workers
    + "2026-09-14 13:02:00,000 20 INFO mydb odoo.addons.base.models.ir_cron: Job 'Sync' (5) fully done "
      "(#loop 1; done 1; remaining 0; duration 30.00s)\n"
    + SRV % ("03:00", "ERROR", "WorkerHTTP (12) timeout after 120s")
    + SRV % ("03:05", "INFO", "Worker (13) virtual memory limit (2147483648) reached.")
    + SRV % ("03:10", "INFO", "Worker (11) max request (8192) reached.")
).encode()


@case
def test_the_whole_servers_workers_peak_busy_time_and_events(c):
    upload(c, "w.log", LOAD_LOG)
    j = analyze(c)[1]
    srv = j["view"]["stats"]["server"]
    assert (srv["peak"], srv["capacity"]) == (3, 3), srv
    assert abs(srv["busy_s"] - 7.5) < 1e-6, srv                       # requests only: the cron worker is not counted
    assert srv["events"] == {"restart": 1, "modules": 1, "kill": 2, "recycle": 1}, srv["events"]
    ev = j["hist"]["events"]
    assert sorted(e[2] for e in ev if e[1] == "kill") == ["12", "13"], ev     # the worker named in the message
    # every database counts: leaving otherdb out changes neither the peak nor the busy time
    other = analyze(c, "&exclude_db=otherdb")[1]["view"]["stats"]["server"]
    assert other == srv, other
    # a time interval: only its minutes
    cut = analyze(c, "&from=%d&to=%d" % (j["window"][0] + 90, j["window"][1]))[1]["view"]["stats"]["server"]
    assert cut["peak"] == 1 and cut["events"] == {"kill": 2, "recycle": 1}, cut


@case
def test_the_workers_panel_rows_and_calls(c):
    upload(c, "w.log", LOAD_LOG)
    w = c.get("/api/workers").get_json()
    rows = {r["pids"][0]: r for r in w["workers"]}                    # one process per row here: none followed another
    assert set(rows) == {"11", "12", "13", "20"} and rows["20"]["kind"] == "cron" and rows["11"]["kind"] == "http", rows
    assert rows["11"]["calls"] == 2 and abs(rows["11"]["busy_s"] - 4.5) < 1e-6, rows["11"]
    assert {p: w["workers"][i]["pids"][0] for p, i in w["lane_of"].items()} == {p: p for p in rows}
    assert w["capacity"] == 3 and w["calls"] is not None and len(w["calls"]) == 5, w["calls"]    # a short span: every call
    cron = [x for x in w["calls"] if x[0] == "20"]
    assert len(cron) == 1 and cron[0][2] == 30.0 and cron[0][3] == "cron: Sync", cron


@case
def test_the_cron_workers_panel_shows_only_crons_typed_by_database(c):
    log = LOAD_LOG + (b"2026-09-14 13:04:00,000 21 INFO otherdb odoo.addons.base.models.ir_cron: Job 'Mail' (6) fully done "
                      b"(#loop 1; done 1; remaining 0; duration 10.00s)\n")
    upload(c, "w.log", log)
    w = c.get("/api/workers?cron=1").get_json()
    rows = {r["pids"][0]: r for r in w["workers"]}
    assert set(rows) == {"20", "21"} and all(r["kind"] == "cron" for r in rows.values()), rows   # no HTTP worker
    assert {r["pids"][0]: {cell[3] for cell in r["cells"]} for r in w["workers"]} == {"20": {"mydb"}, "21": {"otherdb"}}
    assert sorted((x[0], x[4]) for x in w["calls"]) == [("20", "mydb"), ("21", "otherdb")], w["calls"]
    assert not w["kills"], w["kills"]                                    # the HTTP workers' kills are not theirs
    w = c.get("/api/workers?cron=1&exclude_db=otherdb").get_json()        # the databases left out stay (drawn in gray),
    assert sorted((x[0], x[4]) for x in w["calls"]) == [("20", "mydb"), ("21", "otherdb")], w["calls"]   # even past the picked ones' last line


@case
def test_the_cron_workers_table_counts_failed_runs_per_database(c):
    job = ("2026-09-14 13:0%d:00,000 %d INFO %s odoo.addons.base.models.ir_cron: Job 'Sync' (5) %s "
           "(#loop 1; done 1; remaining 0; duration 3.00s)\n")
    log = (job % (1, 20, "mydb", "fully done") + job % (2, 20, "mydb", "failed") + job % (3, 20, "otherdb", "fully done")
           + job % (4, 21, "otherdb", "fully done") + job % (5, 21, "mydb", "failed")).encode()
    upload(c, "f.log", log)
    day = "2026-09-14"
    w = c.get("/api/cron_days").get_json()
    assert w == {"days": [day], "dbs": [["mydb", {day: [1, 2]}], ["otherdb", {day: [2, 0]}]]}, w
    w = c.get("/api/cron_days?exclude_db=otherdb").get_json()               # every database, whatever is picked
    assert w["dbs"] == [["mydb", {day: [1, 2]}], ["otherdb", {day: [2, 0]}]], w["dbs"]
    lo = c.get("/api/workers").get_json()["from"]                           # but only the time interval's runs
    w = c.get("/api/cron_days?from=%d&to=%d" % (lo + 90, lo + 300)).get_json()
    assert w["dbs"] == [["otherdb", {day: [2, 0]}], ["mydb", {day: [0, 1]}]], w["dbs"]   # the runs that ended 13:03 - 13:05


@case
def test_the_cron_runs_per_database_are_split_by_day(c):
    job = ("2026-09-%s %d INFO %s odoo.addons.base.models.ir_cron: Job 'Sync' (5) %s "
           "(#loop 1; done 1; remaining 0; duration 3.00s)\n")
    log = (job % ("14 23:59:00,000", 20, "mydb", "fully done") + job % ("15 00:01:00,000", 20, "mydb", "failed")
           + job % ("15 00:02:00,000", 20, "mydb", "fully done")).encode()
    upload(c, "d.log", log)
    w = c.get("/api/cron_days").get_json()
    assert w == {"days": ["2026-09-14", "2026-09-15"], "dbs": [["mydb", {"2026-09-14": [1, 0], "2026-09-15": [1, 1]}]]}, w


@case
def test_cron_workers_recycled_in_the_same_minute_share_one_row(c):
    import datetime
    lines, t0 = [], datetime.datetime(2026, 9, 14)
    run = ("%s,000 %d INFO %s odoo.addons.base.models.ir_cron: Job 'Sync' (5) fully done "
           "(#loop 1; done 1; remaining 0; duration 20.00s)\n")
    for k in range(100):                            # one cron worker at a time, replaced every 10 minutes
        for j in range(10):                         # (the next one's first run ends in the minute of the last one's last)
            t = (t0 + datetime.timedelta(minutes=9 * k + j, seconds=30)).strftime("%Y-%m-%d %H:%M:%S")
            lines.append(run % (t, 1000 + k, "mydb" if k % 2 else "otherdb"))
    for j in range(3):                              # a second cron worker at once, for a while: a row of its own, only it
        t = (t0 + datetime.timedelta(minutes=300 + j, seconds=30)).strftime("%Y-%m-%d %H:%M:%S")
        lines.append(run % (t, 5000, "mydb"))
    t = (t0 + datetime.timedelta(minutes=95)).strftime("%Y-%m-%d %H:%M:%S")
    lines.append(run % (t, 7, "mydb"))              # a cron run inside an HTTP worker, meanwhile
    lines.append('%s,500 7 INFO mydb werkzeug: 10.0.0.1 - - [x] "GET /web/x HTTP/1.1" 200 - 5 0.1 0.2\n' % t)
    upload(c, "r.log", "".join(sorted(lines)).encode())
    w = c.get("/api/workers?cron=1").get_json()
    assert w["slots"] and [r["lane"] for r in w["workers"]] == ["cron 1", "cron 2", "HTTP 1"], [r["lane"] for r in w["workers"]]
    assert len(w["workers"][0]["pids"]) == 100, len(w["workers"][0]["pids"])    # after the overlap, back on the first row
    assert w["cron_slots"] == 2, w["cron_slots"]                               # the subtitle: 2 slots, 101 processes
    assert [r["pids"] for r in w["workers"][1:]] == [["5000"], ["7"]], [r["pids"] for r in w["workers"][1:]]


@case
def test_one_process_is_a_threaded_server_with_no_worker_count(c):
    upload(c, "t.log", (_req("01:10", 7, "4.0") + _req("01:09", 7, "2.0")).encode())
    srv = analyze(c)[1]["view"]["stats"]["server"]
    assert srv["capacity"] is None and srv["peak"] == 2, srv            # threads: two calls at once in one process


@case
def test_exports_scrub_the_servers_events(c):
    upload(c, "w.log", LOAD_LOG)
    e = json.loads(c.get("/api/export").data)
    start = [x for x in e["hist"]["events"] if x[1] == "restart"][0]
    assert "0.0.0.0" not in start[4] and start[3] == "", start
    assert e["stats"]["server"]["peak"] == 3
    text = c.get("/api/export_text?exclude_db=otherdb").data.decode()
    assert "worker killed" in text and "SERVER" in text, text[:2000]


@case
def test_recycled_workers_share_rows_so_no_time_goes_missing(c):
    import datetime
    import random
    rnd, lines, t0 = random.Random(3), [], datetime.datetime(2026, 9, 14)
    for k in range(300):                            # 300 short-lived processes, two alive at a time, uneven busy time
        for j in range(rnd.randint(5, 20)):
            t = (t0 + datetime.timedelta(minutes=10 * k + j)).strftime("%Y-%m-%d %H:%M:%S")
            lines.append('%s,000 %d INFO mydb werkzeug: 10.0.0.1 - - [x] "GET /web/x HTTP/1.1" 200 - 5 0.1 0.2\n' % (t, 1000 + k))
    upload(c, "r.log", "".join(sorted(lines)).encode())
    w = c.get("/api/workers").get_json()
    assert len(w["workers"]) <= 3 and len(w["lane_of"]) == 300, (len(w["workers"]), len(w["lane_of"]))
    mins = sorted({m for r in w["workers"] for m, *_ in r["cells"]})
    assert all(b - a <= w["base"] for a, b in zip(mins, mins[1:])), "a gap in the timeline"


@case
def test_selected_events_are_a_domain_term_and_leave_the_interval_alone(c):
    upload(c, "w.log", LOAD_LOG)
    one, two = ["2026-09-14 13:03:00", "kill", "12"], ["2026-09-14 13:03:05", "kill", "13"]
    text = c.get("/api/domain?event=" + json.dumps([one])).get_json()["domain"]
    assert '["event", "=", ["2026-09-14 13:03:00", "kill", "12"]]' in text, text
    text = c.get("/api/domain?event=" + json.dumps([one, two])).get_json()["domain"]
    assert '["event", "in", [["2026-09-14 13:03:00", "kill", "12"], ["2026-09-14 13:03:05", "kill", "13"]]]' in text, text
    st = c.post("/api/domain", json={"domain": text}).get_json()["state"]
    assert st["events"] == [one, two] and st["interval"] is None, st
    for bad in ('[["event", "in", [["x"]]]]', '[["event", "=", ["13:03", "kill", "12"]]]', '["!", ["event", "=", %s]]' % json.dumps(one)):
        assert c.post("/api/domain", json={"domain": bad}).status_code == 400, bad


DOWN_LOG = (
    _req("00:10", 11, "0.1")
    + "2026-09-14 13:01:00,000 11 ERROR mydb odoo.sql_db: bad query\nTraceback x\npsycopg2.OperationalError: could not connect\n"
    + "2026-09-14 13:01:30,000 11 WARNING mydb odoo.modules.registry: the database system is starting up\n"
    + _req("02:00", 11, "0.1").replace(" 200 ", " 503 ")
    + _req("03:00", 11, "0.1")
    + _req("20:00", 11, "0.1")                      # 17 minutes without a line
    + SRV % ("21:00", "INFO", "HTTP service (werkzeug) running on 0.0.0.0:8069")
    + _req("21:10", 11, "0.1")
).encode()


@case
def test_downtime_spans_from_db_errors_gateway_errors_silence_and_restarts(c):
    upload(c, "d.log", DOWN_LOG)
    down = analyze(c)[1]["hist"]["down"]
    kinds = {d[0]: d for d in down}
    w0 = 1789390800                                 # 2026-09-14 13:00:00
    assert kinds["db"][1:] == [w0 + 60, w0 + 120, 2], down            # an exception line and a message, one span
    assert kinds["gateway"][1:3] == [w0 + 120, w0 + 180], down
    assert kinds["silence"][1:3] == [w0 + 240, w0 + 1200], down        # from the minute after 13:03 to 13:20
    assert kinds["restart"][1:3] == [w0 + 1200, w0 + 1260], down        # from the line before it, to the second
    assert c.get("/api/workers").get_json()["down"] == down


@case
def test_a_killed_worker_was_stuck_in_its_request_until_the_kill(c):
    upload(c, "w.log", LOAD_LOG)
    w = c.get("/api/workers").get_json()
    kill = [k for k in w["kills"] if k[0] == "12"][0]
    assert kill[1] == 1789390980 and kill[2] == 1789390869.0, kill      # from its last call's end (13:01:09) to the kill
    assert not w["slots"] and w["workers"][w["lane_of"]["12"]]["pids"] == ["12"]


@case
def test_default_view_hides_these_columns_and_marks_no_event(c):
    upload(c, "w.log", LOAD_LOG)
    v = c.post("/api/domain", json={"domain": "[]"}).get_json()["state"]["view"]
    assert v["table"]["hidden_columns"] == ["http_5xx", "bottleneck", "type", "sql_s", "python_s", "fails", "ms_sql_per_query"], v
    assert v["markers"] == [] and v["panels_hidden"] == [], v   # the server events: a form of General Info


CPU_LOG = (
    _req("00:10", 11, "0.1")
    + "2026-09-14 13:00:11,000 11 INFO mydb odoo.addons.base_import.models.base_import: importing 2000 rows... \n"
    + "2026-09-14 13:16:00,000 11 INFO ? odoo.service.server: Worker (11) CPU time limit (900) reached. \n"
    + "2026-09-14 13:16:00,000 11 ERROR ? odoo.service.server: Worker (11) Exception occurred, exiting... \n"
    + "2026-09-14 13:16:01,000 12 INFO ? odoo.registry: Registry loaded in 2.3s \n"
    + "2026-09-14 13:17:00,000 1 INFO ? odoo.service.server: WorkerCron (20) max age (1800s) reached. \n"
    + _req("17:30", 12, "0.1")
    + SRV % ("17:31", "INFO", "HTTP service (werkzeug) running on 0.0.0.0:8069")     # a reload: no gap, no downtime
    + _req("17:32", 13, "0.1")
).encode()


@case
def test_a_cpu_limit_kill_keeps_what_the_worker_was_doing(c):
    upload(c, "c.log", CPU_LOG)
    j = analyze(c)[1]
    assert j["view"]["stats"]["server"]["events"] == {"kill": 1, "modules": 1, "recycle": 1, "restart": 1}, j["view"]["stats"]["server"]
    kill = [e for e in j["hist"]["events"] if e[1] == "kill"][0]
    assert kill[5] == ["13:00:11 odoo.addons.base_import.models.base_import: importing 2000 rows..."], kill
    assert not [d for d in j["hist"]["down"] if d[0] == "restart"], j["hist"]["down"]
    k = c.get("/api/workers").get_json()["kills"][0]
    assert k[0] == "11" and k[2] == 1789390810 and k[4] == kill[5], k        # stuck from its last call's end (13:00:10)
    text = c.get("/api/export_text").data.decode()
    assert "importing 2000 rows" in text


@case
def test_frequent_events_are_thinned_evenly_kills_never(c):
    from logtool import web
    lines = "".join("2026-09-14 %02d:%02d:00,000 7 INFO ? odoo.registry: Registry loaded in 1.0s\n" % (h, m)
                    for h in range(13, 16) for m in range(60))
    lines += "2026-09-14 15:59:30,000 1 ERROR ? odoo.service.server: WorkerHTTP (7) timeout after 120s\n"
    saved = web.results.MAX_EVENTS
    web.results.MAX_EVENTS = 50
    try:
        upload(c, "e.log", (_req("13:00:00"[:5], 7, "0.1") + lines).encode())
        h = analyze(c)[1]["hist"]
    finally:
        web.results.MAX_EVENTS = saved
    mods = [e for e in h["events"] if e[1] == "modules"]
    assert len(mods) == 50 and h["events_cut"] == {"modules": 180}, (len(mods), h["events_cut"])
    assert mods[0][0] < "2026-09-14T13:05" and mods[-1][0] > "2026-09-14T15:50", (mods[0], mods[-1])   # spread, not the first ones
    assert [e for e in h["events"] if e[1] == "kill"], "kills are never thinned"


@case
def test_kills_and_restarts_are_kept_past_the_events_cap(c):
    # past EVENT_KEEP events in one piece every kind was dropped: a log full of "Registry loaded" lost its kills
    from logtool.parser import workers
    lines = "".join("2026-09-14 13:%02d:00,000 7 INFO ? odoo.registry: Registry loaded in 1.0s\n" % m for m in range(30))
    lines += ("2026-09-14 13:40:00,000 1 INFO ? odoo.service.server: HTTP service (werkzeug) running on h:8069\n"
              "2026-09-14 13:50:00,000 1 ERROR ? odoo.service.server: WorkerHTTP (7) timeout after 120s\n")
    saved, workers.EVENT_KEEP = workers.EVENT_KEEP, 10
    try:
        upload(c, "e.log", (_req("00:00", 7, "0.1") + lines).encode())
        kinds = [e[1] for e in analyze(c)[1]["hist"]["events"]]
    finally:
        workers.EVENT_KEEP = saved
    assert kinds.count("modules") == 10 and kinds.count("restart") == 1 and kinds.count("kill") == 1, kinds


@case
def test_saas_19_4_workers_log_their_own_limits(c):
    # these lines name no pid and come under the worker's own logger: they were neither kills nor recycles
    log = (_req("00:00", 7, "0.1") + _req("00:01", 8, "0.1")
           + "2026-09-14 13:01:00,000 7 INFO mydb odoo.service.server.WorkerHTTP: Virtual memory limit (4294967296) reached.\n"
           + "2026-09-14 13:02:00,000 8 INFO mydb odoo.service.server.WorkerCron: Max request (8192) reached.\n")
    upload(c, "s.log", log.encode())
    ev = [(e[1], e[2]) for e in analyze(c)[1]["hist"]["events"]]
    assert ev == [("kill", "7"), ("recycle", "8")], ev


DUMP = ("2026-09-14 13:05:00,000 11 INFO ? odoo.tools.misc: \n"
        "# Thread: <Thread(Worker WorkerHTTP (11) workthread, started daemon 1)> (db:mydb) (uid:39) "
        "(url:https://x.odoo.com/web/dataset/call_kw/base_import.import/execute_import) (qc:25369 qt:256.002 pt:1412.324)\n"
        'File: "/usr/lib/python3.12/threading.py", line 1030, in _bootstrap\n  self._bootstrap_inner()\n'
        'File: "/home/odoo/src/odoo/19.0/odoo/http.py", line 2000, in __call__\n  x\n'
        'File: "/home/odoo/src/odoo/19.0/addons/base_import/models/base_import.py", line 1500, in execute_import\n  x\n'
        'File: "/home/odoo/src/odoo/19.0/odoo/sql_db.py", line 440, in execute\n  x\n'
        "\n# Thread: <_MainThread(MainThread, started 2)> (db:n/a) (uid:n/a) (url:n/a) (qc:n/a qt:n/a pt:n/a)\n"
        'File: "/home/odoo/src/odoo/19.0/odoo/tools/misc.py", line 927, in dumpstacks\n  x\n'
        "2026-09-14 13:05:00,000 12 INFO ? odoo.tools.misc: \n"
        "# Thread: <Thread(Worker WorkerHTTP (12) workthread, started daemon 1)> (db:mydb) (uid:7) (url:https://x.odoo.com/mail/data) "
        "(qc:n/a qt:0.4 pt:4.1)\n"
        'File: "/usr/lib/python3/dist-packages/werkzeug/serving.py", line 390, in handle\n  x\n'
        'File: "/usr/lib/python3.12/socket.py", line 707, in readinto\n  x\n')


@case
def test_a_stack_dump_says_what_each_worker_was_running(c):
    upload(c, "d.log", (_req("00:10", 11, "0.1") + DUMP + _req("05:10", 13, "0.1")).encode())
    dumps = [e for e in analyze(c)[1]["hist"]["events"] if e[1] == "dump"]
    assert [(e[2], e[3]) for e in dumps] == [("11", "mydb"), ("12", "mydb")], dumps
    busy, idle = dumps
    assert busy[4] == "running /web/dataset/call_kw/base_import.import/execute_import · uid 39 · 1668 s so far (SQL 256 s, Python 1412 s)", busy
    assert busy[5][-2:] == ["addons/base_import/models/base_import.py:1500 execute_import", "odoo/sql_db.py:440 execute"], busy[5]
    assert idle[4] == "idle (last request /mail/data, uid 7)", idle
    w = c.get("/api/workers").get_json()
    d = {x[0]: x for x in w["dumps"]}
    assert d["11"][2] == 1789390800 - 1668 + 300 and d["12"][5] is True, d      # running since 1668 s before 13:05:00


@case
def test_a_stall_is_when_requests_collapse_though_the_log_goes_on(c):
    lines = []
    for m in range(30):                                  # 30 requests a minute, then 2 minutes at 1, then back
        for s in range(1 if m in (20, 21) else 30):
            lines.append(_req("%02d:%02d" % (m, s), 11 + s % 3, "0.1"))
    upload(c, "s.log", "".join(lines).encode())
    stalls = [d for d in analyze(c)[1]["hist"]["down"] if d[0] == "stall"]
    assert [(d[1], d[2], d[3]) for d in stalls] == [(1789390800 + 1200, 1789390800 + 1320, 2)], stalls


@case
def test_a_silence_is_not_a_stall_too(c):
    # minutes without a single line counted as minutes without requests: one gap was down twice over
    lines = [_req("%02d:%02d" % (m, s), 11 + s % 3, "0.1") for m in list(range(20)) + list(range(30, 40)) for s in range(30)]
    upload(c, "s.log", "".join(lines).encode())
    down = [(d[0], d[1] - 1789390800, d[2] - 1789390800) for d in analyze(c)[1]["hist"]["down"]]
    assert down == [("silence", 1200, 1800)], down


MANUAL = ("2026-09-14 13:00:05,000 11 INFO mydb odoo.addons.base.models.ir_cron: Job 'Sync' (5) starting\n"
          "2026-09-14 13:00:09,000 11 INFO mydb odoo.addons.base.models.ir_cron: Job 'Sync' (5) fully done "
          "(#loop 1; done 1; remaining 0; duration 4.00s)\n"
          '2026-09-14 13:00:09,010 11 INFO mydb werkzeug: 10.0.0.1 - - [x] "POST /web/dataset/call_button/ir.cron/method_direct_trigger'
          '#ir.cron.method_direct_trigger HTTP/1.1" 200 - 50 1.0 3.0\n')


@case
def test_a_cron_run_manually_is_its_request_not_a_cron_run_too(c):
    from logtool import profiler as olp
    from support import _profile
    upload(c, "m.log", (_req("00:01", 11, "0.1") + MANUAL).encode())
    rows = {r["operation"]: r for r in analyze(c)[1]["view"]["rows"]}
    assert "cron: Sync" not in rows and rows["call_button ir.cron.method_direct_trigger"]["total_s"] == 4.0, rows
    _, d = support_detail(c, "operation", "call_button ir.cron.method_direct_trigger")
    assert any("Sync" in e["sample"] for e in d["sources"]["items"]), d["sources"]      # its cron lines: logged during it
    path, _p = _profile(_req("00:01", 11, "0.1") + MANUAL)
    assert olp.scan_op_occurrences(path, "operation", "cron: Sync", set(), None, None, 10) == []
    # the same lines from a cron worker, its next run starting after: a cron run of its own
    c2 = __import__("support").fresh()
    worker = MANUAL.replace(" 11 ", " 20 ").splitlines(True)[:2] + [
        "2026-09-14 13:00:20,000 20 INFO mydb odoo.addons.base.models.ir_cron: Job 'Other' (6) starting\n"]
    upload(c2, "w.log", "".join(worker).encode())
    assert {r["operation"]: r["calls"] for r in analyze(c2)[1]["view"]["rows"]}.get("cron: Sync") == 1


@case
def test_a_scheduled_run_before_a_run_manually_still_counts(c):
    # a threaded server runs crons and requests in one process: a scheduled run that ended before a "Run manually"
    # request began is no part of it (it disappeared from the table)
    from logtool import profiler as olp
    from support import _profile
    log = ("2026-09-14 13:00:00,000 500 INFO mydb odoo.addons.base.models.ir_cron: Job 'Scheduled' (1) starting\n"
           "2026-09-14 13:00:05,000 500 INFO mydb odoo.addons.base.models.ir_cron: Job 'Scheduled' (1) fully done "
           "(#loop 1; done 3; remaining 0; duration 5.00s)\n"
           "2026-09-14 13:00:30,000 500 INFO mydb werkzeug: 10.0.0.1 - - [14/Sep/2026 13:00:30] "
           '"POST /web/dataset/call_kw/ir.cron/method_direct_trigger HTTP/1.1" 200 - 10 0.1 0.2\n')
    upload(c, "t.log", log.encode())
    assert {r["operation"]: r["calls"] for r in analyze(c)[1]["view"]["rows"]}.get("cron: Scheduled") == 1
    path, _p = _profile(log)
    assert [o["line"] for o in olp.scan_op_occurrences(path, "operation", "cron: Scheduled", set(), None, None, 10)] == [2]


def support_detail(c, by, name):
    from support import detail
    return detail(c, by, name)


@case
def test_a_kill_gets_what_its_worker_logged_in_an_earlier_piece(c):
    from logtool import profiler as olp
    from support import _profile
    first = (_req("00:10", 11, "0.1")
             + "2026-09-14 13:00:11,000 11 INFO mydb odoo.addons.base_import.models.base_import: importing 556 rows... \n"
             + "2026-09-14 13:00:12,000 11 WARNING mydb py.warnings: ir.actions.server(2519,):106: DeprecationWarning: x\n"
             + "2026-09-14 13:00:20,000 11 WARNING mydb py.warnings: ir.actions.server(2519,):106: DeprecationWarning: x\n")
    second = ("2026-09-14 13:30:00,000 11 WARNING mydb py.warnings: ir.actions.server(2519,):106: DeprecationWarning: x\n"
              + "2026-09-14 13:45:11,000 1 ERROR ? odoo.service.server: WorkerHTTP (11) timeout after 2700s\n")
    loads = []
    for text in (first, second):                                 # two pieces, as two chunks of one file
        _path, p = _profile(text)
        loads += [part.load for part in p.parts.values() if part.load is not None]
    load = olp.Load()
    for x in loads:
        load.merge(x)
    kill = [e for e in olp.resolve_kills(load).events if e[1] == "kill"][0]
    assert kill[5] == ("13:00:11 odoo.addons.base_import.models.base_import: importing 556 rows...",
                       "13:00:12 → 13:30:00 ×3 py.warnings WARNING: ir.actions.server(2519,):106: DeprecationWarning: x"), kill


@case
def test_a_stack_dump_opens_its_own_lines_not_another_process_dump(c):
    # two processes dumped in the same second: each dump's lines listed both
    upload(c, "d.log", (_req("00:10", 11, "0.1") + DUMP).encode())
    analyze(c)
    got = {pid: [x["line"] for x in c.get("/api/event_lines?stamp=%s&kind=dump&pid=%s" % (quote("2026-09-14T13:05:00"), pid)).get_json()]
           for pid in ("11", "12")}
    assert got == {"11": [2], "12": [16]}, got


@case
def test_a_workers_own_limit_line_is_not_what_it_was_doing(c):
    # the kill's own line was listed as what the worker logged before it
    upload(c, "a.log", _req("00:00", 7, "0.1").encode())
    upload(c, "b.log", b"2026-09-14 13:01:50,000 13 INFO mydb odoo.service.server: Worker (13) virtual real memory "
                       b"limit (2147483648) reached.\n")
    kills = [e for e in analyze(c)[1]["hist"]["events"] if e[1] == "kill"]
    assert len(kills) == 1 and not kills[0][5], kills


@case
def test_a_memory_limit_is_no_request_stuck_until_the_kill(c):
    # Odoo logs it once the request ended and the worker exits: the chart drew it stuck since its last call
    upload(c, "m.log", (_req("00:00", 13, "0.1") + "2026-09-14 13:00:40,000 13 INFO mydb odoo.service.server: "
                        "Worker (13) virtual real memory limit (2147483648) reached.\n").encode())
    analyze(c)
    kills = c.get("/api/workers").get_json()["kills"]
    assert [(k[0], k[2]) for k in kills] == [("13", None)], kills


@case
def test_an_odoo_sh_kill_at_info_is_no_cron_run_in_the_raw_lines_either(c):
    # the table counted no run (the parser pairs ERROR lines only) but the raw lines listed one
    upload(c, "s.log", b"2026-09-14 10:00:10,000 12 INFO db1 odoo.addons.base.models.ir_cron: Job 'Sync' (5) starting\n"
                       b"2026-09-14 10:01:40,000 0 INFO ? odoo.sh: Worker process (pid=12) was killed by signal 9\n")
    rows = [r["operation"] for r in analyze(c)[1]["view"]["rows"]]
    lines = c.get("/api/op_lines?by=family&name=cron").get_json()
    assert "cron: Sync" not in rows and not lines, (rows, lines)


@case
def test_a_kill_takes_no_line_of_a_request_its_worker_finished_before(c):
    # a line of an earlier piece was listed as what the killed worker was doing, though that request ended after it
    upload(c, "a.log", b"2026-09-14 13:00:00,000 11 INFO mydb odoo.addons.stock.models.stock_quant: doing X\n")
    upload(c, "b.log", _req("00:30", 11, "30.0").encode())
    upload(c, "c.log", b"2026-09-14 13:02:00,000 1 ERROR ? odoo.service.server: WorkerHTTP (11) timeout after 120s\n")
    kills = [e for e in analyze(c)[1]["hist"]["events"] if e[1] == "kill"]
    assert len(kills) == 1 and not any("doing X" in ln for ln in kills[0][5]), kills


@case
def test_a_restart_hands_workers_over_and_does_not_double_them(c):
    old = "".join(_req("%02d:%02d" % (m, 1), pid, "0.1") for m in range(0, 5) for pid in (11, 12, 13))
    new = "".join(_req("%02d:%02d" % (m, 30), pid, "0.1") for m in range(4, 9) for pid in (21, 22, 23))
    start = SRV % ("04:00", "INFO", "HTTP service (werkzeug) running on 0.0.0.0:8069")      # the restart, as Odoo logs it
    upload(c, "r.log", "".join(sorted((old + new + start).splitlines(True))).encode())
    assert analyze(c)[1]["view"]["stats"]["server"]["capacity"] == 3       # not 6 in the minute they overlap


@case
def test_two_restarts_in_a_minute_are_three_generations_not_their_sum(c):
    gen = lambda pids, secs: "".join(_req("05:%02d" % s, p, "0.1") for p in pids for s in secs)    # noqa: E731
    lines = (gen((11, 12, 13), (1, 2)) + SRV % ("05:10", "INFO", "HTTP service (werkzeug) running on 0.0.0.0:8069")
             + gen((21, 22, 23), (12, 14)) + SRV % ("05:30", "INFO", "HTTP service (werkzeug) running on 0.0.0.0:8069")
             + gen((31, 32, 33), (32, 40, 50)))
    upload(c, "g.log", "".join(sorted(lines.splitlines(True))).encode())
    assert analyze(c)[1]["view"]["stats"]["server"]["capacity"] == 3       # 9 processes ended a call in 13:05


SH = "2026-09-14 13:%s,000 0 %s mydb odoo.sh: %s\n"       # Odoo.sh's supervisor: process 0, the database's name
SH_LOG = (
    _req("00:10", 11, "0.1")
    + "2026-09-14 13:00:20,000 11 WARNING mydb odoo.http: <function odoo.addons.web.controllers.export.web_export_xlsx> called ignoring args {'token'}\n"
    + SH % ("01:08", "ERROR", "Worker process (pid=11) was killed by signal 9 (most likely hit a memory limit, please check your custom modules memory usage.)")
    + "2026-09-14 13:02:00,000 20 INFO mydb odoo.addons.base.models.ir_cron: Job 'Sync' (5) starting\n"
    + SH % ("05:00", "ERROR", "Worker process (pid=20) was killed by signal 9 (most likely hit a memory limit, please check your custom modules memory usage.)")
    + SH % ("06:00", "WARNING", "Platform cannot reach the instance to launch scheduled actions. The instance returned http code None. If the error persists the scheduled actions will be disabled.")
    + _req("07:00", 12, "0.1")
).encode()


@case
def test_odoo_sh_kills_and_unreachable_platform(c):
    upload(c, "sh.log", SH_LOG)
    j = analyze(c)[1]
    kills = [e for e in j["hist"]["events"] if e[1] == "kill"]
    assert [k[2] for k in kills] == ["11", "20"], kills                     # the worker named in the message, not 0
    assert kills[0][5] == ["13:00:20 odoo.http WARNING: <function odoo.addons.web.controllers.export.web_export_xlsx> called ignoring args {'token'}"], kills[0]
    w = {k[0]: k for k in c.get("/api/workers").get_json()["kills"]}
    assert w["11"][2] == 1789390810, w["11"]                                # stuck since its last call (13:00:10)
    rows = {r["operation"]: r for r in j["view"]["rows"]}
    assert rows["cron: Sync"]["calls"] == 1 and rows["cron: Sync"]["fails"] == 1, rows.get("cron: Sync")   # the run it killed
    _, d = detail(c, "operation", "cron: Sync")
    assert [v[0] for v in next(f for f in d["facts"] if f["detail"] == "status")["values"]] == ["killed (signal 9)"], d["facts"]
    assert [x[0] for x in j["hist"]["down"]] == ["platform"], j["hist"]["down"]
    assert all(x[2] - x[1] >= 60 for x in j["hist"]["down"]), j["hist"]["down"]   # its minutes whole, never 0 s long


@case
def test_a_kill_logged_at_info_is_an_error_and_an_event_opens_its_lines(c):
    upload(c, "w.log", LOAD_LOG)
    j = analyze(c)[1]
    mem = [i for i in j["view"]["issues"] if "virtual memory limit" in i["message"]]
    assert [(i["level"], i["n"]) for i in mem] == [("ERROR", 1)], j["view"]["issues"]
    assert not [i for i in j["view"]["issues"] if "max request" in i["message"]]       # a recycle is no error
    k = mem[0]
    q = "level=ERROR&logger=%s&msg=%s" % (k["logger"], quote(k["message"]))
    occ = c.get("/api/issue_lines?" + q).get_json()
    assert [o["line"] for o in occ] == [9], occ                                    # the scanner agrees
    ev = next(e for e in j["hist"]["events"] if e[1] == "kill" and e[2] == "13")
    lines = c.get("/api/event_lines?stamp=%s&kind=kill&pid=13" % quote(ev[0])).get_json()
    assert [(o["line"], o["pid"]) for o in lines] == [(9, "13")], lines
    ctx = c.get("/api/issue_context?file=%s&line=9&before=50&after=5&pid=13" % lines[0]["file"]).get_json()
    assert ctx["pid"] == "13" and ctx["nums"] == [5, 9], ctx                       # worker 13's request, then its kill
    own = c.get("/api/issue_context?file=%s&line=9&before=50&after=5&pid=line" % lines[0]["file"]).get_json()
    assert own["pid"] == "1" and own["nums"] == [1, 8, 9, 10], own              # the master's own lines
    assert c.get("/api/event_lines?stamp=x&kind=kill&pid=13").status_code == 400


@case
def test_a_kill_shows_the_last_line_its_worker_logged_even_in_an_earlier_piece(c):
    from logtool import profiler as olp
    from support import _profile
    upload(c, "w.log", LOAD_LOG)
    kills = {e[2]: e for e in analyze(c)[1]["hist"]["events"] if e[1] == "kill"}
    assert kills["12"][5] == ['13:01:09 werkzeug: 10.0.0.1 - - [14/Sep/2026 13:01:09] '
                              '"POST /web/dataset/call_kw/sale.order/read HTTP/1.1" 200 - 5 0.0 2.0'], kills["12"]
    assert (kills["12"][6], kills["13"][6]) == ("call_kw sale.order.read", "call_kw sale.order.read"), kills   # grouped
    assert olp.last_key("odoo.http: user 42 failed") == "odoo.http: user # failed" and olp.last_key("") == ""
    own = SRV.replace(" 1 ", " 13 ") % ("03:05", "INFO", "Worker (13) virtual memory limit (2147483648) reached.")
    _path, p = _profile(_req("01:08", 13, "1.0") + own)      # the worker's own "limit reached" line is not its last
    ev = [e for part in p.parts.values() if part.load for e in part.load.events if e[1] == "kill"]
    assert [e[5][0][:8] for e in ev] == ["13:01:08"], ev
    loads = []
    for text in (_req("00:10", 11, "0.1"), SRV % ("45:11", "ERROR", "WorkerHTTP (11) timeout after 2700s")):
        _path, p = _profile(text)                                # two pieces: the worker logs nothing in the kill's
        loads += [part.load for part in p.parts.values() if part.load is not None]
    load = olp.Load()
    for x in loads:
        load.merge(x)
    kill = [e for e in olp.resolve_kills(load).events if e[1] == "kill"][0]
    assert kill[5][0].startswith("13:00:10 werkzeug: ") and len(kill[5]) == 1, kill
    assert olp.last_key(kill[6]) == "call_kw sale.order.read", kill
