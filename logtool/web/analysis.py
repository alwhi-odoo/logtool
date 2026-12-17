"""`analyze()`: the answer to /api/analyze (files -> databases -> time interval), and the focused `timeline()`.
"""

from __future__ import annotations

from . import state
from .. import profiler as olp
from .loading import _file_json, _load
from .results import (
    MAX_BINS, NICE_MIN, _add_fails, _add_hist, _issue_json, _op_rows, _rebin, _summary, _timeline_for, _timeline_total,
)
from .selection import _base, _cut, _select
from .slowq import _slow_queries, _sq_view
from .state import CUTS, FILES, FULL, LOCK, MAX_HIST_OPS, NOFILT, NoData, ORDER, SUMMARIES, TIMELINES
from .util import _cache_get, _iso, _remember, _secs


def _summary_view(entry, files):
    """An analyze()-shaped result built entirely from a previously exported summary (see export()) --
    no raw log data backs it, so the file / database / time-interval controls stay empty; the client
    hides them once it sees no window. A newer export's own "hist" carries the histogram along with it
    (an older one, from before export() saved it, has none, so the histogram stays empty too)."""
    hist = entry.get("hist")
    for r in entry.get("rows", []) + [r for g in entry.get("groups", {}).values() for r in g]:
        r.setdefault("fails", 0)                                   # an export from before failures were counted
        r.setdefault("fail_pct", 0)
    entry["totals"].setdefault("fails", 0)
    return {
        "files": [_file_json(f) for f in files],
        "databases": [],
        "excluded_db": [],
        "interval": None,
        "window": None,
        # export() drops the real file names for privacy, keeping only their count (files_n); the view
        # normally carries one entry per file (only their number is ever shown), so a same-length filler
        # reproduces that without inventing names that were never there.
        "view": dict(entry, rows_key="import", files=[None] * entry.get("files_n", 0)),
        "full_totals": entry["totals"],
        "hist_key": "import" if hist else None,
        "hist": hist if hist else {"base": 1, "all": [], "ops": []},
        "imported": True,
        "pinned_ops": [],
    }


def analyze(exclude_db, exclude_file, interval, init, have_hist=None, have_rows=None, flt=NOFILT, pins=None):
    """Files -> databases -> time interval. Raises NoData when there is nothing to show."""
    with LOCK:
        files = [FILES[i] for i in ORDER]
        for f in files:
            _load(f)
        if not files:
            raise NoData("no files loaded")
        has_logs = any(f.get("kind") != "summary" and f["usable"] and f["id"] not in exclude_file for f in files)
        if not has_logs:
            summ = next((f for f in files
                         if f.get("kind") == "summary" and f["usable"] and f["id"] not in exclude_file), None)
            if summ is not None:
                return _summary_view(SUMMARIES[summ["id"]], files)

        files, inc, dbs, exclude_db = _select(exclude_db, exclude_file, init)
        ids = tuple(f["id"] for f in inc)
        excl = frozenset(exclude_db)
        full = _cache_get(FULL, (ids, excl, flt[0]))
        if full is None:
            prof = _base(ids, excl, flt)
            full = _remember(FULL, (ids, excl, flt[0]), {
                "summary": _summary(prof, inc),
                "timeline": _timeline_for(prof),
                "rows": _op_rows(prof),
                "window": [_secs(prof.t_min), _secs(prof.t_max) + 1] if prof.t_min else None,
            })

        sel = "%s|%s|%s|%s" % (",".join("%s.%s" % (i, FILES[i].get("gen", 0)) for i in ids),   # gen: a watched log grew
                               "\x1f".join(sorted(excl)), flt[0] or "", state.ONLY_DB or "")
        hist_key = sel                                                          # the operation timelines depend on this only
        view, rows, rows_key = full["summary"], full["rows"], sel + "|full"
        slow = _slow_queries(excl, exclude_file, None, flt)
        window = full["window"]
        if not window and slow:                                                 # slow-query logs alone: their span
            window = [int(slow[0][1].end), int(slow[-1][1].end) + 1]
            view = dict(view, stats=dict(view["stats"], window=[_iso(window[0]), _iso(window[1] - 1)],
                                         duration_s=window[1] - 1 - window[0]))
        if interval:
            lo, hi = interval
            if window and lo >= window[1] and any(f.get("live") for f in inc):  # a live window after the newest line:
                pass                                                            # nothing logged in it yet, not an error
            elif window:                                                        # nothing outside the logs can be selected
                lo, hi = max(lo, window[0]), min(hi, window[1])
            if not window or lo >= hi:
                raise NoData("the interval lies outside the loaded logs")
            if (lo, hi) == tuple(window):
                interval = None
            else:
                interval = (lo, hi)
                key = (ids, excl, lo, hi, flt[0])
                cut = _cache_get(CUTS, key)
                if cut is None:
                    prof = _cut(inc, ids, excl, lo, hi, flt)
                    cut = _remember(CUTS, key, {"summary": _summary(prof, inc), "rows": _op_rows(prof)})
                view, rows, rows_key = cut["summary"], cut["rows"], "%s|%d-%d" % (sel, lo, hi)
                slow = [x for x in slow if lo <= x[1].end < hi]

        timeline = full["timeline"]
        # what the client has pinned (chart items, selected errors) even when it is outside the top MAX_ISSUES
        # messages / MAX_HIST_OPS operation timelines that are sent anyway
        pinned_ops = []
        pin_issues = [tuple(k) for k in (pins or {}).get("issues", [])
                      if tuple(k) not in {(r["level"], r["logger"], r["message"]) for r in view["issues"]}]
        pin_ops = [o for o in (pins or {}).get("ops", []) if o not in {x["operation"] for x in timeline["ops"]}]
        if pin_issues or pin_ops:
            whole = _base(ids, excl, flt)
            prof = _cut(inc, ids, excl, interval[0], interval[1], flt) if interval else whole
            base = _timeline_total(prof)[1]
            pinned = [dict(_issue_json(prof, k, prof.issues[k], base), pinned=True) for k in pin_issues if k in prof.issues]
            if pinned:
                view = dict(view, issues=view["issues"] + pinned)
            pinned_ops = [{"family": whole.det_fam.get(o, ""), "app": whole.det_app.get(o, ""), "operation": o,
                           "hist": _rebin(whole.det[o].hist, timeline["base"], whole.det[o].fh)} for o in pin_ops if o in whole.det]
        return {
            "files": [_file_json(f) for f in files],                             # parsing may just have found problems
            "databases": dbs,
            "excluded_db": sorted(excl),
            "interval": list(interval) if interval else None,
            "window": window,
            "slowq": _sq_view(slow),
            "view": dict(view, rows=None if have_rows == rows_key else rows, rows_key=rows_key),
            "full_totals": full["summary"]["totals"],
            # the histogram is always the whole file + database selection, so it only travels when that
            # selection changed (the client says which one it already has)
            "hist_key": hist_key,
            "hist": dict(timeline, ops=None) if have_hist == hist_key else timeline,
            "pinned_ops": pinned_ops,
        }


def timeline(exclude_db, exclude_file, interval, flt, issue_keys, pin_ops=(), interval2=None):
    """The histogram of just seconds [from, to) (the "Focus interval" button), at the finest bucket size that
    span allows -- down to 1 minute however long the whole log is -- plus the timelines of the pinned
    warnings / errors (issue_keys) over the same span. Same shapes as _timeline_for(), plus "segs": the spans
    shown, in time order. interval2: a second span (two intervals compared), shown beside the first with the time
    between them cut out; when the two overlap or touch, they are shown as one span."""
    with LOCK:
        _, inc, _, exclude_db = _select(exclude_db, exclude_file, False)
        ids, excl = tuple(f["id"] for f in inc), frozenset(exclude_db)
        prof = _base(ids, excl, flt)
        if not prof.t_min:
            raise NoData("the selection has no timestamps")
        w0, w1 = _secs(prof.t_min), _secs(prof.t_max) + 1
        lo, hi = interval or (w0, w1)
        if not (interval and any(f.get("live") for f in inc)):                 # live: the window up to now, logged in or not
            lo, hi = max(lo, w0), min(hi, w1)
        if lo >= hi:
            raise NoData("the interval lies outside the loaded logs")
        segs = [(lo, hi)]
        if interval2:
            lo2, hi2 = max(interval2[0], w0), min(interval2[1], w1)
            if lo2 >= hi2:
                raise NoData("the compared interval lies outside the loaded logs")
            segs = sorted(segs + [(lo2, hi2)])
            if segs[1][0] <= segs[0][1]:                                       # they overlap or touch: one span
                segs = [(segs[0][0], max(segs[0][1], segs[1][1]))]
        key = (ids, excl, flt[0], tuple(segs), tuple(issue_keys), tuple(pin_ops))
        hit = _cache_get(TIMELINES, key)
        if hit is not None:
            return hit
        mins = [(a // 60, -(-b // 60)) for a, b in segs]
        span = sum(m1 - m0 for m0, m1 in mins)
        base = next((n for n in NICE_MIN if span / n <= MAX_BINS), NICE_MIN[-1])

        def cut(h):
            return {m: v for m, v in h.items() if any(m0 <= m < m1 for m0, m1 in mins)}
        total, fails, per = {}, {}, []
        for op, b in prof.det.items():
            h = cut(b.hist)
            if h:
                fh = cut(b.fh or {})
                _add_hist(total, h)
                _add_fails(fails, fh)
                per.append((sum(v[1] + v[2] + v[3] for v in h.values()), op, h, fh))
        per.sort(key=lambda x: -x[0])
        issues = []
        for k in issue_keys:
            e = prof.issues.get(k)
            issues.append({"level": k[0], "logger": k[1], "message": k[2], "hist": _rebin(cut(e[6]), base) if e else []})
        return _remember(TIMELINES, key, {
            "base": base, "from": segs[0][0], "to": segs[-1][1], "segs": [list(s) for s in segs],
            "all": _rebin(total, base, fails), "issues": issues,
            "ops": [{"family": prof.det_fam.get(op, ""), "app": prof.det_app.get(op, ""), "operation": op,
                     "hist": _rebin(h, base, fh)} for i, (_, op, h, fh) in enumerate(per)
                     if i < MAX_HIST_OPS or op in pin_ops or prof.det_fam.get(op) in olp.JOB_KINDS],
        }, 8)
