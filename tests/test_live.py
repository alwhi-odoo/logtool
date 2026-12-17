"""Live mode: one log file of this machine watched as it grows.
"""

from __future__ import annotations

import os
import tempfile

from support import OP, RPC, analyze, case

from logtool.web import routes_live


def _calls(c, rows_key=None):
    j = analyze(c, "&rows=" + rows_key if rows_key else "")[1]
    rows = j["view"]["rows"]
    return (None if rows is None else sum(r["calls"] for r in rows if r["operation"] == OP)), j["view"]["rows_key"]


def _watch(c, data):
    path = os.path.join(tempfile.mkdtemp(), "odoo.log")
    with open(path, "wb") as fh:
        fh.write(data)
    r = c.post("/api/live", json={"path": path})
    assert r.status_code == 200, r.get_json()
    return path, r.get_json()["id"]


def _append(path, data):
    with open(path, "ab") as fh:
        fh.write(data)


@case
def test_a_watched_log_is_read_again_as_it_grows(c):
    path, fid = _watch(c, RPC % b"0.1")
    assert c.get("/api/files").get_json()[0]["live"] is True
    calls, key = _calls(c)
    assert calls == 1
    assert c.post("/api/live/" + fid).get_json()["changed"] is False
    _append(path, RPC % b"0.2" + RPC % b"0.3")
    assert c.post("/api/live/" + fid).get_json()["changed"] is True
    calls, key2 = _calls(c, key)                     # the rows the page holds are stale: sent again
    assert calls == 3 and key2 != key, (calls, key, key2)
    _append(path, (RPC % b"0.4")[:40])               # a line still being written waits for the next look
    assert c.post("/api/live/" + fid).get_json()["changed"] is False
    _append(path, (RPC % b"0.4")[40:])
    assert c.post("/api/live/" + fid).get_json()["changed"] is True
    assert _calls(c)[0] == 4
    lines = c.get("/api/op_lines?by=operation&name=" + OP).get_json()
    assert [o["line"] for o in lines] == [1, 2, 3, 4], lines    # the raw lines number on across the chunks


@case
def test_a_watched_log_past_its_tail_keeps_its_chunks(c):
    old = routes_live.LIVE_TAIL
    routes_live.LIVE_TAIL = 1                        # every chunk is big: what is appended gets chunks of its own
    try:
        path, fid = _watch(c, RPC % b"0.1")
        _calls(c)
        for k in range(3):
            _append(path, RPC % b"0.2")
            assert c.post("/api/live/" + fid).get_json()["changed"] is True
        assert _calls(c)[0] == 4
        lines = c.get("/api/op_lines?by=operation&name=" + OP).get_json()
        assert [o["line"] for o in lines] == [1, 2, 3, 4], lines
    finally:
        routes_live.LIVE_TAIL = old


@case
def test_a_rotated_log_is_read_from_its_start(c):
    path, fid = _watch(c, RPC % b"0.1" + RPC % b"0.2")
    assert _calls(c)[0] == 2
    with open(path, "wb") as fh:                     # logrotate's copytruncate, then Odoo writes on
        fh.write(RPC % b"0.3")
    assert c.post("/api/live/" + fid).get_json()["changed"] is True
    assert _calls(c)[0] == 1


@case
def test_a_line_cut_short_at_the_end_is_read_again_once_whole(c):
    # the last line, still being written when read, stayed as first read: the request it ends was never counted
    line = RPC % b"0.2"
    path, fid = _watch(c, RPC % b"0.1" + line[:60])
    assert _calls(c)[0] == 1
    _append(path, line[60:])
    j = c.post("/api/live/" + fid).get_json()
    assert j["changed"] is True and isinstance(j["gen"], int), j
    assert _calls(c)[0] == 2


@case
def test_a_log_replaced_by_a_bigger_one_is_read_from_its_start(c):
    # a new file at the path, bigger than the old one: it was read on from the old one's size
    old = routes_live.LIVE_TAIL
    routes_live.LIVE_TAIL = 1                        # not the small file's last chunk read again whatever happened
    try:
        path, fid = _watch(c, RPC % b"0.1")
        assert _calls(c)[0] == 1
        new = path + ".new"
        with open(new, "wb") as fh:
            fh.write(2 * (RPC.replace(b"search_read", b"search_reax") % b"0.1") + RPC % b"0.2")
        os.replace(new, path)
        assert c.post("/api/live/" + fid).get_json()["changed"] is True
        assert _calls(c)[0] == 1
    finally:
        routes_live.LIVE_TAIL = old


@case
def test_live_mode_refuses_a_slow_query_log(c):
    from test_slowq import SQ
    path = os.path.join(tempfile.mkdtemp(), "postgresql.log")
    with open(path, "wb") as fh:
        fh.write(SQ)
    r = c.post("/api/live", json={"path": path})
    assert r.status_code == 400 and c.get("/api/files").get_json() == [], r.get_json()


@case
def test_stopping_keeps_the_file_as_it_was_read(c):
    path, fid = _watch(c, RPC % b"0.1")
    _calls(c)
    assert c.delete("/api/live/" + fid).status_code == 200
    assert c.get("/api/files").get_json()[0]["live"] is False
    assert c.post("/api/live/" + fid).status_code == 404
    assert os.path.isfile(path)                       # read where it is: never removed
    assert c.delete("/api/files/" + fid).status_code == 200 and os.path.isfile(path)


@case
def test_live_mode_only_watches_a_plain_file_of_this_machine(c):
    path = os.path.join(tempfile.mkdtemp(), "odoo.log")
    open(path, "wb").close()
    assert c.post("/api/live", json={"path": path}, environ_base={"REMOTE_ADDR": "10.0.0.9"}).status_code == 403
    assert c.post("/api/live", json={"path": path + ".missing"}).status_code == 400
    assert c.post("/api/live", json={"path": path + ".gz"}).status_code == 400
    assert c.post("/api/live", json={}).status_code == 400
    assert c.get("/api/files").get_json() == []


@case
def test_a_live_window_keeps_the_last_minutes_and_follows_the_log(c):
    at = lambda hm, s: RPC.replace(b"13:05:09", hm) % s
    path, fid = _watch(c, at(b"13:00:00", b"0.1") + at(b"13:05:09", b"0.2"))
    w = analyze(c)[1]["window"]
    j = analyze(c, "&from=%d&to=%d" % (w[1] - 60, w[1] + 86400))[1]          # the last minute, to past the log's end
    assert j["interval"] == [w[1] - 60, w[1]], j["interval"]
    assert sum(r["calls"] for r in j["view"]["rows"] if r["operation"] == OP) == 1
    _append(path, at(b"13:05:30", b"0.3"))                                   # appended: in the same window, moved on
    assert c.post("/api/live/" + fid).get_json()["changed"] is True
    j = analyze(c, "&from=%d&to=%d" % (w[1] - 60, w[1] + 86400))[1]
    assert j["interval"][1] == w[1] + 21 and sum(r["calls"] for r in j["view"]["rows"] if r["operation"] == OP) == 2, j["interval"]


@case
def test_a_live_window_after_the_newest_line_is_empty_not_an_error(c):
    path, fid = _watch(c, RPC % b"0.1")
    w = analyze(c)[1]["window"]
    q = "&from=%d&to=%d" % (w[1] + 300, w[1] + 360)                         # Odoo has been quiet for 5 minutes
    s, j = analyze(c, q)
    assert s == 200 and j["interval"] == [w[1] + 300, w[1] + 360], (s, j.get("error"), j.get("interval"))
    assert not any(r["calls"] for r in j["view"]["rows"]), j["view"]["rows"]
    c.delete("/api/live/" + fid)                                             # an ordinary file: still refused
    assert analyze(c, q)[0] == 400


@case
def test_a_live_windows_chart_runs_up_to_now(c):
    path, fid = _watch(c, RPC % b"0.1")
    w = analyze(c)[1]["window"]
    q = "/api/timeline?from=%d&to=%d" % (w[1] - 540, w[1] + 61)              # the last 10 minutes, the newest line 1 min ago
    t = c.get(q).get_json()
    assert t["segs"] == [[w[1] - 540, w[1] + 61]] and sum(e[1] for e in t["all"]) == 1, t.get("error") or t["segs"]
    c.delete("/api/live/" + fid)                                             # an ordinary file: cut to the log
    assert c.get(q).get_json()["segs"] == [[w[0], w[1]]]
