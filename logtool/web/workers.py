"""The workers panel: the whole server's worker processes, minute by minute (see olp.Load), and over a short
enough span every call they ran; the workers killed at their time limit and the request they were stuck in; when
the server or its database was down. With cron=True, the cron workers alone: only the cron runs, each cell and call
typed by the database it ran for.
"""

from __future__ import annotations

import re
import sys
import time

from . import state
from .. import profiler as olp
from .results import NICE_MIN
from .selection import _carried, _check_on_disk, _heavy, _pieces, _prof_for, _select
from .state import LOCK, NoData
from .util import _secs, _stamp_secs

MAX_COLS = 400          # columns of the per-minute view
MAX_WORKERS = 150       # rows (worker slots, see _lanes)
_SO_FAR = re.compile(r"· (\d+) s so far")    # a busy thread of a stack dump (see workers.dump_message in the parser)
MAX_PROCS = 60          # up to this many processes in the span, one row each (else slots)
CALLS_SPAN = 6 * 3600   # up to this span (seconds), every call is drawn too
MAX_CALLS = 20000


def workers(exclude_db, exclude_file, interval, cron=False):
    """cron: the cron runs alone, their type the database they ran for (see olp.Load.cron_work). {"from", "to", "base", "capacity", "slots": whether rows are worker slots (else one row per process),
    "cron_slots": the cron worker slots (the most cron processes running at once),
    "workers": rows (see _rows), "lane_of": {pid: row}, "calls": [[worker, start s, seconds, operation, type, db]] or
    None (span too long, or more than MAX_CALLS of them: "calls_cut" says how many), "kills": [[worker, kill s, stuck from s or None,
    message, [lines it logged during the request it died in]]], "dumps": [[worker, s, running since s or None,
    message, [deepest frames], idle?]] (stack dumps), "down": [[kind, from s, to s, lines]] (see olp.down_spans)}."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        ids = tuple(f["id"] for f in inc)
        prof = _heavy(_prof_for(inc, ids, frozenset(exclude_db), interval))
        if not prof.t_min:
            raise NoData("the selection has no timestamps")
        whole = _heavy(_prof_for(inc, ids, frozenset(), interval)) if cron and not interval else prof   # cron: every
        lo, hi = interval or (_secs(whole.t_min), _secs(whole.t_max) + 1)                               # database's span
        files = [(f["id"], f["name"], f["path"]) for f in inc]
        load = prof.load or olp.Load()
        m0, m1 = lo // 60, -(-hi // 60)
        base = next((n for n in NICE_MIN if (m1 - m0) / n <= MAX_COLS), NICE_MIN[-1])
        procs, worked = {}, {}                      # pid -> its row so far; pid -> the minutes it worked
        web = load.born if cron else ()            # the processes that ended an HTTP request: HTTP workers
        for (pid, m), (busy, calls, longest, fam) in (load.cron_work if cron else load.work).items():
            worked.setdefault(pid, []).append(m)
            if not m0 <= m < m1:
                continue
            w = procs.get(pid)
            if w is None:
                w = procs[pid] = {"pid": pid, "busy_s": 0.0, "calls": 0, "http": False, "first": m, "last": m, "cells": {}}
            w["busy_s"] += busy
            w["calls"] += calls
            w["http"] = w["http"] or (pid in web if cron else fam != "cron")
            w["first"], w["last"] = min(w["first"], m), max(w["last"], m)
            k = m // base * base
            c = w["cells"].get(k)
            if c is None:
                w["cells"][k] = [busy, calls, longest, fam]
            else:
                c[0] += busy
                c[1] += calls
                if longest > c[2]:
                    c[2], c[3] = longest, fam
        kills, dumps = [], []
        for e in load.events:                                  # killed at a time limit: stuck in its last request
            st, kind, pid, _db, msg = e[:5]
            t = _secs(st)
            if cron and pid not in load.cron and "Cron" not in msg:   # not a worker that ran crons
                continue
            if kind == "dump" and lo <= t < hi:                # a stack dump: what it was running, since when
                so_far = _SO_FAR.search(msg)
                dumps.append([pid, t, t - int(so_far.group(1)) if so_far else None, msg, list(e[5]) if len(e) > 5 else [],
                              msg.startswith("idle")])
                if pid not in procs:
                    procs[pid] = {"pid": pid, "busy_s": 0.0, "calls": 0, "http": pid in web if cron else True, "first": t // 60, "last": t // 60,
                                  "cells": {}}
                continue
            if kind != "kill" or not lo <= t < hi:
                continue
            lim = olp.KILL_LIMIT.search(msg)
            kills.append([pid, t, int(lim.group(1) or lim.group(2)) if lim else None, msg, list(e[5]) if len(e) > 5 else []])
            if pid not in procs:                                # no call in the span: its row shows the kill alone
                m = t // 60
                procs[pid] = {"pid": pid, "busy_s": 0.0, "calls": 0, "http": "Cron" not in msg, "first": m, "last": m,
                              "cells": {}}
            procs[pid]["last"] = max(procs[pid]["last"], t // 60)
        capacity = load.capacity()
        down = [d for d in olp.down_spans(load, lo, hi) if d[2] > lo and d[1] < hi]
        for k in kills:                                         # the end of its last minute of work before the kill
            k.append(max([(m + 1) * 60 for m in worked.get(k[0], ()) if (m + 1) * 60 <= k[1]], default=None))
    slots = len(procs) > MAX_PROCS
    out, lane_of = _lanes(procs, cron) if slots else _rows(procs, cron)
    packed = out if slots else _lanes(procs, cron)[0] if cron else ()  # cron: how many ran at once, at most
    calls, cut = None, False
    if hi - lo <= CALLS_SPAN:
        _check_on_disk(files)
        kw = dict(by="operation", name=None, exclude_db=set(), lo=lo, hi=hi, limit=sys.maxsize, only_db=state.ONLY_DB,
                  carried=_carried())
        calls = []
        for part in olp.scan_pieces("op", [(f[2], p) for f in files for p in _pieces(f[0], f[2], lo, hi)], kw):
            for o in part:
                if cron and o["family"] != "cron":
                    continue
                if o["seconds"] is not None and (o["family"] not in olp.JOB_KINDS or o["family"] == "cron"):
                    end = _stamp_secs(o["stamp"])
                    calls.append([o["pid"], round(end - o["seconds"], 3), o["seconds"], o["operation"],
                                  o["db"] if cron else o["family"], o["db"]])
        calls.sort(key=lambda c: c[1])
        cut = len(calls) if len(calls) > MAX_CALLS else False   # too many to draw: per minute instead, never a part of
        calls = None if cut else calls                          # them (the rest of the span would look idle)
    for k in kills:                                             # when the request it died in started: its last call's end
        pid, t, lim, msg, _during, prev = k                     # before the kill (exact when the calls are here), or
        ends = [c[1] + c[2] for c in calls or () if c[0] == pid and c[1] + c[2] <= t]
        prev = max(ends) if ends else prev
        if _during:                                             # it was already at it when it logged its first line
            hh, mm, ss = (int(x) for x in _during[0][:8].split(":"))
            first = t // 86400 * 86400 + hh * 3600 + mm * 60 + ss
            first -= 86400 if first > t else 0                  # (logged before midnight, killed after)
            prev = first if prev is None else min(prev, first)
        if "memory limit (" in msg:                             # Odoo's own memory limit: logged once its request ended,
            k[2] = None                                         # then the worker exits: it was stuck in nothing
        elif lim is None:                                       # no limit named (Odoo.sh: killed by a signal, its memory):
            k[2] = round(prev, 3) if prev is not None else None # since its last call
        elif "CPU" in msg:                                      # 900 CPU seconds: it started at least that long before,
            k[2] = round(prev if prev is not None and prev <= t - lim else t - lim, 3)   # after the worker's last call
        else:                                                   # a real-time limit: it started that long before
            k[2] = round(max(t - lim, prev) if prev is not None else t - lim, 3)
        del k[5]
    return {"from": lo, "to": hi, "base": base, "capacity": capacity, "slots": slots, "workers": out, "lane_of": lane_of,
            "calls": calls, "calls_cut": cut, "kills": kills, "dumps": dumps, "down": down,
            "cron_slots": sum(r["kind"] == "cron" for r in packed)}


def cron_days(exclude_file, interval):
    """The cron runs of every database (whatever databases are picked) in the selected files and time interval, per
    day of the log's clock: {"days": ["YYYY-MM-DD", ...], "dbs": [[database, {day: [successful, failed]}]], the
    databases with the most runs first}. Failed: ended "failed", killed, or an ERROR while it ran (parser/facts.py)."""
    with LOCK:
        _, inc, _, _ = _select(set(), exclude_file, False)
        prof = _heavy(_prof_for(inc, tuple(f["id"] for f in inc), frozenset(), interval))
        dbs = getattr(prof, "cron_dbs", {})
    day = lambda d: time.strftime("%Y-%m-%d", time.gmtime(d * 86400))   # noqa: E731
    rows = [[db, {day(d): [n - f, f] for d, (n, f) in sorted(days.items())}] for db, days in dbs.items()]
    rows.sort(key=lambda r: (-sum(a + b for a, b in r[1].values()), r[0]))
    return {"days": sorted({d for _, days in rows for d in days}), "dbs": rows}


def _cells(c):
    return [[k, round(v[0], 1), v[1], v[3], v[4]] for k, v in sorted(c.items())]


def _rows(procs, cron=False):
    """One row per process: HTTP workers first (cron: last), each kind by when it first worked."""
    out, lane_of = [], {}
    for w in sorted(procs.values(), key=lambda w: (w["http"] == cron, w["first"], w["pid"])):
        lane_of[w["pid"]] = len(out)
        out.append({"lane": w["pid"], "kind": "http" if w["http"] else "cron", "pids": [w["pid"]], "busy_s": round(w["busy_s"], 1),
                    "calls": w["calls"], "cells": _cells({k: c + [w["pid"]] for k, c in w["cells"].items()})})
    return out, lane_of


def _lanes(procs, cron=False):
    """Worker processes packed into rows ("slots"), when there are too many for one row each: a process that ended
    frees its row for the next one (to the minute), so a long log shows as many rows as processes overlapped. Returns
    ([{"lane", "kind", "pids", "busy_s", "calls", "cells": [[bucket, busy s, calls, type, pid]]}], {pid: row index})."""
    out, lane_of = [], {}
    for kind in ("cron", "http") if cron else ("http", "cron"):
        ends = []                                   # (last minute, row index) of each slot of this kind
        for w in sorted((w for w in procs.values() if w["http"] == (kind == "http")), key=lambda w: (w["first"], w["last"], w["pid"])):
            # a cron worker is replaced when it is recycled, often in the same minute: that minute frees its row too
            free = [e for e in ends if e[0] < w["first"] or (kind == "cron" and e[0] == w["first"])]
            if free:                                # the first free row: the rows below only fill while more ran at once
                e = min(free, key=lambda e: e[1])   # (the oldest free row would alternate rows after any overlap)
                ends.remove(e)
                i = e[1]
            elif len(out) >= MAX_WORKERS:           # more at once than can be drawn: left out
                continue
            else:
                i = len(out)
                out.append({"lane": "%s %d" % (kind.upper() if kind == "http" else kind, sum(r["kind"] == kind for r in out) + 1),
                            "kind": kind, "pids": [], "busy_s": 0.0, "calls": 0, "cells": {}})
            ends.append((w["last"], i))
            lane = out[i]
            lane_of[w["pid"]] = i
            lane["pids"].append(w["pid"])
            lane["busy_s"] += w["busy_s"]
            lane["calls"] += w["calls"]
            for k, c in w["cells"].items():
                mine = lane["cells"].get(k)
                if mine is None:
                    lane["cells"][k] = c + [w["pid"]]
                else:
                    mine[0] += c[0]
                    mine[1] += c[1]
                    if c[2] > mine[2]:
                        mine[2], mine[3], mine[4] = c[2], c[3], w["pid"]
    for lane in out:
        lane["busy_s"] = round(lane["busy_s"], 1)
        lane["cells"] = _cells(lane["cells"])
    return out, lane_of
