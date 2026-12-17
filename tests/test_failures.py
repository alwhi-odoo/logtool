"""Failed calls: what counts as one, where they show (rows, statistics, histogram, details), the `failed` field.
"""

from __future__ import annotations

import json
from urllib.parse import quote

from support import _profile, analyze, case, detail, upload

from logtool import profiler as olp


def _req(t, pid, status, path="/web/dataset/call_kw/sale.order/write"):
    return ('2026-09-14 13:%s,000 %d INFO mydb werkzeug: 10.0.0.1 - - [14/Sep/2026 13:%s] '
            '"POST %s HTTP/1.1" %s - 5 0.1 0.2\n' % (t, pid, t, path, status))


WRITE = "call_kw sale.order.write"
FAIL_LOG = (
    # an RPC error: Odoo logs the ERROR and answers 200
    "2026-09-14 13:00:01,500 11 ERROR mydb odoo.http: Exception during request handling.\nTraceback x\nUserError: no\n"
    + _req("00:02", 11, "200")
    + "2026-09-14 13:00:03,500 12 WARNING mydb odoo.models: only a warning\n"           # a warning is no failure
    + _req("00:04", 12, "200")
    + _req("00:05", 13, "500")
    + _req("00:06", 13, "403")
    + _req("00:07", 13, "404")                                                         # a 404 is no failure
    + "2026-09-14 13:01:00,000 14 INFO mydb odoo.addons.base.models.ir_cron: Job 'Sync' (5) starting\n"
    "2026-09-14 13:01:02,000 14 INFO mydb odoo.addons.base.models.ir_cron: Job 'Sync' (5) failed "
    "(#loop 1; done 0; remaining 3; duration 2.00s)\n"
).encode()


@case
def test_failures_are_5xx_4xx_but_404_errors_logged_during_and_failed_runs(c):
    upload(c, "f.log", FAIL_LOG)
    j = analyze(c)[1]
    rows = {r["operation"]: r for r in j["view"]["rows"]}
    assert (rows[WRITE]["calls"], rows[WRITE]["fails"]) == (5, 3), rows[WRITE]     # 200 + ERROR, 500, 403
    assert rows[WRITE]["fail_pct"] == 60 and rows["cron: Sync"]["fails"] == 1, rows
    s = j["view"]["stats"]
    assert s["fails"] == 4 and j["view"]["totals"]["fails"] == 4, s
    assert dict(s["fail_causes"]) == {"ERROR logged": 1, "HTTP 5xx": 1, "HTTP 4xx": 1, "failed": 1}, s["fail_causes"]
    assert sum(b[5] for b in j["hist"]["all"]) == 4, j["hist"]["all"]               # the histogram's failed column
    _, d = detail(c, "operation", WRITE)
    f = d["failures"]
    assert f["fails"] == 3 and dict(f["statuses"]) == {"500": 1, "403": 1}, f
    assert [(e["level"], e["message"]) for e in f["errors"]] == [("ERROR", "Exception during request handling.")], f


@case
def test_the_failed_field_filters_and_the_scanners_agree(c):
    upload(c, "f.log", FAIL_LOG)
    xd = "&xd=" + quote('[["failed", "=", true]]')
    rows = {r["operation"]: r for r in analyze(c, xd)[1]["view"]["rows"]}
    assert (rows[WRITE]["calls"], rows[WRITE]["fails"]) == (3, 3) and rows["cron: Sync"]["calls"] == 1, rows
    lines = c.get("/api/op_lines?by=operation&name=%s%s" % (quote(WRITE), xd)).get_json()
    assert len(lines) == 3, lines
    why = "&xd=" + quote('[["failure", "=", "ERROR logged"]]')
    assert {r["operation"]: r["calls"] for r in analyze(c, why)[1]["view"]["rows"]}[WRITE] == 1
    assert len(c.get("/api/op_lines?by=operation&name=%s%s" % (quote(WRITE), why)).get_json()) == 1
    path, _p = _profile(FAIL_LOG.decode())
    ff = {"extra": [["failed", "=", False]]}
    assert len(olp.scan_op_occurrences(path, "operation", WRITE, set(), None, None, 10, ff=ff)) == 2


@case
def test_failure_series_and_columns_are_domain_settings(c):
    upload(c, "f.log", FAIL_LOG)
    view = {"items": [{"operation": WRITE, "bars": ["fails"], "lines": ["avg_ms"]}],
            "table": {"sort": ["fails", "desc"], "hidden_columns": ["fail_pct"]}}
    text = c.get("/api/domain?view=" + quote(json.dumps(view))).get_json()["domain"]
    st = c.post("/api/domain", json={"domain": text}).get_json()["state"]["view"]
    assert st["items"][0]["bars"] == ["fails"] and st["items"][0]["lines"] == ["avg_ms"], st
    assert st["table"]["sort"] == ["fails", "desc"] and st["table"]["hidden_columns"] == ["fail_pct"], st
    bad = '[["chart.item", "=", {"issue": ["ERROR", "odoo.http", "x"], "bars": ["fails"]}]]'
    assert c.post("/api/domain", json={"domain": bad}).status_code == 400            # an issue has no failures
