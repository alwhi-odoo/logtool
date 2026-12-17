"""What the details popup of one row shows: example lines, untimed lines, facts, durations, requests during a cron;
and what each client IP of the selection did (the "Filter by IP" statistic).
"""

from __future__ import annotations

import bisect
import sys

from . import state
from .. import profiler as olp
from .durations import DUR_EDGES, _bin_add, _bins, _durations
from .results import NICE_MIN, _add_fails, _add_hist, _facts_json, _ip_logins, _rebin, _span
from .selection import _carried, _check_on_disk, _heavy, _pieces, _prof_for, _select
from .state import LOCK, NOFILT
from .util import _iso, _stamp_secs


MAX_EXAMPLES = 3        # operations of an app / type whose slowest log line is shown


def _examples(op, b):
    """The real access / job lines kept for one operation: slowest, first and first failing (duplicates dropped)."""
    ex, out, seen = b.ex or {}, [], set()
    for kind in ("slow", "first", "err"):
        e = ex.get(kind)
        if e and e[-1] not in seen:
            seen.add(e[-1])
            out.append({"kind": {"slow": "slowest", "first": "first seen", "err": "first failing"}[kind], "operation": op,
                        "line": e[-1], "seconds": round(e[0], 3) if kind == "slow" else None})
    return out


def _sources(prof, ops, calls):
    """Untimed log lines that were logged while `ops` ran (matched by worker and time), most frequent first."""
    agg = {}
    for op in ops:
        for key, (n, line, runs, secs) in prof.src.get(op, {}).items():
            e = agg.get(key)
            if e is None:
                e = agg[key] = {"key": key, "n": 0, "sample": line, "ops": {}, "runs": 0, "secs": 0.0}
            e["n"] += n
            e["runs"] += runs
            e["secs"] += secs
            e["sample"] = e["sample"] or line
            e["ops"][op] = e["ops"].get(op, 0) + n
    out = sorted(agg.values(), key=lambda e: -e["n"])
    for e in out:
        e["per_call"] = round(e["n"] / calls, 2) if calls else None
        e["avg_ms"] = round(1000 * e.pop("secs") / e["runs"], 1) if e["runs"] else None   # of the requests / jobs that logged it
        e["ops"] = sorted(e["ops"].items(), key=lambda kv: -kv[1])[:3]
    return {"total": sum(e["n"] for e in out), "distinct": len(out), "items": out}


def _failures(prof, ops):
    """Why the calls of `ops` failed (see facts.failure in the parser): how many, by cause, by failing HTTP status, and the
    ERROR / CRITICAL messages logged while they ran (most frequent first)."""
    causes, statuses, errors = {}, {}, []
    for op in ops:
        b = prof.det[op]
        for c, n in (b.fc or {}).items():
            causes[c] = causes.get(c, 0) + n
        for st, n in b.st.items():
            if st[:1] == "5" or (st[:1] == "4" and st != "404"):
                statuses[st] = statuses.get(st, 0) + n
    want = set(ops)
    for key, during in prof.issue_ops.items():
        n = sum(c for op, c in during.items() if op in want)
        if n and key[0] != "WARNING":
            errors.append({"level": key[0], "logger": key[1], "message": key[2], "n": n})
    errors.sort(key=lambda e: -e["n"])
    return {"fails": sum(prof.det[op].fails for op in ops),
            "causes": sorted(causes.items(), key=lambda kv: -kv[1]),
            "statuses": sorted(statuses.items(), key=lambda kv: -kv[1]),
            "errors": errors[:50], "errors_n": len(errors)}


def _group_ops(prof, by, name):
    """The operations of one operation / app / type row, heaviest first."""
    if by == "operation":
        return [name] if name in prof.det else []
    owner = prof.det_app if by == "app" else prof.det_fam
    return sorted((op for op in prof.det if owner.get(op) == name), key=lambda op: -prof.det[op].total)


def _row_facts(prof, by, name, logged=False):
    """The facts dict (see olp._fact) behind one row: an operation's own, or those of every operation of an app / type,
    and its seconds twin (see olp._fact_time; None for a warning / error, which has no time of its own).
    logged: those of the lines logged while its requests ran instead (users and records, see Profile._logged_facts)."""
    if by == "issue":
        return ({} if logged else prof.issue_facts.get(name) or {} if name in prof.issues else {}), None
    own, own_t = (prof.op_logged, prof.op_logged_s) if logged else (prof.op_facts, prof.op_facts_s)
    ops = _group_ops(prof, by, name)
    if by == "operation":
        return (own.get(name) or {}, own_t.get(name) or {}) if ops else ({}, {})
    facts, times = {}, {}
    for op in ops:
        olp.merge_facts(facts, own.get(op) or {})
        olp.merge_fact_times(facts, times, own_t.get(op) or {})
    return facts, times


def _facts_view(prof, prof0, by, name, flt, logged=False):
    """Every kept value behind one row, for its details tab. A detail the row is filtered on lists its values
    from the unfiltered selection instead (prof0), so more of them can still be picked."""
    facts, times = _row_facts(prof, by, name, logged)
    facts, times = dict(facts), None if times is None else dict(times)
    want = (flt[1] or {}).get(by, {}).get(name) or {}
    if want:
        unf, unf_t = _row_facts(prof0, by, name, logged)
        for slot in want:
            if slot in unf:
                facts[slot] = unf[slot]
                if times is not None:
                    times[slot] = unf_t.get(slot) or {}
    out = _facts_json(facts, _ip_logins(prof0), olp.FACT_KEEP, times)
    for f in out:
        f["unfiltered"] = f["detail"] in want
    return out


def request_durations(exclude_db, exclude_file, interval, flt=NOFILT):
    """How long the requests of the selection took (the "Request time" statistic's histogram): see _durations."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        ids, excl = tuple(f["id"] for f in inc), frozenset(exclude_db)
        prof = _heavy(_prof_for(inc, ids, excl, interval, flt))
        return {"durations": _durations([b for op, b in prof.det.items()
                                         if prof.det_fam.get(op) not in olp.JOB_KINDS])}


MAX_CLIENT_ROWS = 500   # client IPs listed by the "Filter by IP" statistic (the busiest)


def clients(exclude_db, exclude_file, interval, flt=NOFILT):
    """What each client IP of the selection did (see Profile._client: assets and scanner probes left out): {"ips",
    "requests", "seconds", "avg_requests", "avg_seconds", "avg_span_s", "other" (requests of the
    IPs past IP_KEEP in a parsed piece, not told apart), "rows": the busiest MAX_CLIENT_ROWS [{"ip", "requests", "seconds",
    "avg_ms", "first", "last", "span_s" (first to last minute), "sessions",
    "logins"}]}."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        ids, excl = tuple(f["id"] for f in inc), frozenset(exclude_db)
        prof = _heavy(_prof_for(inc, ids, excl, interval, flt))
        logins, sessions = _ip_logins(prof), {}
        for c in prof.clients:                                  # (ip + session from 19.4: the CLIENT_KEEP first only)
            ip, _, sess = c.partition(" ")
            if sess:
                sessions[ip] = sessions.get(ip, 0) + 1
        totals = sorted(prof.ip_totals.items(), key=lambda kv: (-kv[1][0], kv[0]))
        every = sum(int(v[0]) for h in prof.clients.values() for v in h.values())   # the same requests, every one
        other = max(0, every - sum(t[0] for _, t in totals))   # those of IPs past IP_KEEP in a piece: not told apart
    rows = []
    for ip, (n, secs, lo, hi) in totals:
        rows.append({"ip": ip, "requests": n, "seconds": round(secs, 3), "sessions": sessions.get(ip, 0),
                     "avg_ms": round(1000 * secs / n, 1) if n else 0, "first": _iso(lo * 60)[:16], "last": _iso(hi * 60)[:16],
                     "span_s": (hi - lo + 1) * 60, "logins": logins.get(ip, [])[:5]})
    n = len(rows)
    avg = lambda k: round(sum(r[k] for r in rows) / n, 3) if n else 0   # noqa: E731
    return {"ips": n, "requests": sum(r["requests"] for r in rows), "seconds": round(sum(r["seconds"] for r in rows), 3),
            "avg_requests": avg("requests"), "avg_seconds": avg("seconds"),
            "avg_span_s": avg("span_s"), "other": other, "rows": rows[:MAX_CLIENT_ROWS]}


def cron_requests(name, exclude_db, exclude_file, interval, flt=NOFILT):
    """The requests that ran while cron operation `name` was running, re-found by re-reading the loaded files: a
    request counts when its span (its end, less its duration) overlaps a run's, to the second. {"runs", "requests",
    "avg_ms" (None: none), "durations" (see _durations)}."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        files = [(f["id"], f["name"], f["path"]) for f in inc]
    lo, hi = interval if interval else (None, None)
    _check_on_disk(files)
    kw = dict(by="operation", name=None, exclude_db=exclude_db, lo=lo, hi=hi, limit=sys.maxsize, ff=flt[1],
              only_db=state.ONLY_DB, carried=_carried())
    tasks = [(f[2], piece) for f in files for piece in _pieces(f[0], f[2], lo, hi)]
    runs, reqs = [], []
    for part in olp.scan_pieces("op", tasks, kw):
        for o in part:
            if o["seconds"] is None:
                continue
            end = _stamp_secs(o["stamp"])
            if o["operation"] == name:
                runs.append((end - o["seconds"], end))
            elif o["family"] not in olp.JOB_KINDS:
                reqs.append((end - o["seconds"], end, o["seconds"]))
    merged = []                                    # the runs' spans, overlapping ones joined: [(start, end)] by start
    for a, b in sorted(runs):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    starts = [m[0] for m in merged]
    during = []
    for a, b, secs in reqs:
        k = bisect.bisect_right(starts, b) - 1     # the last run starting by the request's end
        if k >= 0 and merged[k][1] >= a:
            during.append(secs)
    during.sort()
    counts = [0.0] * (len(DUR_EDGES) + 1)
    _bin_add(counts, during)
    return {"runs": len(runs), "requests": len(during),
            "avg_ms": round(1000 * sum(during) / len(during), 3) if during else None,
            "durations": {"bins": _bins(counts), "estimated": False}}


MAX_FORM_BINS = 400     # a form's requests-over-time chart: at most this many buckets sent


def _timeline(bs):
    """When the calls of one or more operations happened: {"base": minutes per bucket, "rows": [[bucket start minute,
    calls, sql s, py s, unsplit s, failed]]}, at most MAX_FORM_BINS buckets (see _rebin)."""
    total, fails = {}, {}
    for b in bs:
        _add_hist(total, b.hist)
        _add_fails(fails, b.fh)
    span = (max(total) - min(total) + 1) if total else 1
    base = next((n for n in NICE_MIN if span / n <= MAX_FORM_BINS), NICE_MIN[-1])
    return {"base": base, "rows": _rebin(total, base, fails)}


def _detail(prof, by, name, facts, logged=()):
    """What the popup of one operation / app / type shows: example log lines and the untimed lines matched to it.
    logged: the details of the lines logged while it ran (users, records), like facts but from those lines."""
    ops = _group_ops(prof, by, name)
    if not ops:                                 # filtered away, or gone from the selection
        return dict({"found": False}, **({"facts": facts} if facts else {}), **({"logged_facts": logged} if logged else {}))
    if by == "operation":
        b = prof.det[name]
        first, last, active = _span(b)
        return {"found": True, "by": by, "name": name, "examples": _examples(name, b),
                "top_ops": [], "sources": _sources(prof, [name], b.n), "facts": facts, "logged_facts": logged,
                "durations": _durations([b]), "failures": _failures(prof, [name]), "timeline": _timeline([b]),
                "calls": b.n, "first": first, "last": last, "active_minutes": active}
    first, last, active = _span(*(prof.det[op] for op in ops))
    calls = sum(prof.det[op].n for op in ops)
    examples = []
    for op in ops[:MAX_EXAMPLES]:
        examples += _examples(op, prof.det[op])[:1]                 # the slowest line of each heaviest operation
    return {"found": True, "by": by, "name": name, "examples": examples,
            "top_ops": [{"operation": op, "calls": prof.det[op].n, "total_s": round(prof.det[op].total, 3)}
                        for op in ops],
            "ops_n": len(ops),
            "sources": _sources(prof, ops, calls),
            "durations": _durations([prof.det[op] for op in ops]), "failures": _failures(prof, ops),
            "timeline": _timeline([prof.det[op] for op in ops]),
            "facts": facts, "logged_facts": logged, "calls": calls,
            "first": first, "last": last, "active_minutes": active}


def detail(by, name, exclude_db, exclude_file, interval, flt=NOFILT):
    """The popup data for one row of the operation / app / type table, for the same selection the table shows."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        ids, excl = tuple(f["id"] for f in inc), frozenset(exclude_db)
        prof = _heavy(_prof_for(inc, ids, excl, interval, flt))
        prof0 = _heavy(_prof_for(inc, ids, excl, interval)) if flt[0] else prof
        d = _detail(prof, by, name, _facts_view(prof, prof0, by, name, flt),
                    _facts_view(prof, prof0, by, name, flt, logged=True))
        if d["found"] and olp.F_DUR in ((flt[1] or {}).get(by, {}).get(name) or {}):
            # filtered on its durations: every call's, from the unfiltered selection, so more spans can be picked
            d["durations"] = dict(_durations([prof0.det[op] for op in _group_ops(prof0, by, name)]), unfiltered=True)
        return d


def issue_detail(key, exclude_db, exclude_file, interval, flt=NOFILT):
    """Every kept detail behind one warning / error (the analysis only sends the most frequent few)."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        ids, excl = tuple(f["id"] for f in inc), frozenset(exclude_db)
        prof = _prof_for(inc, ids, excl, interval, flt)
        prof0 = _prof_for(inc, ids, excl, interval) if flt[0] else prof
        return {"found": key in prof.issues, "facts": _facts_view(prof, prof0, "issue", key, flt)}
