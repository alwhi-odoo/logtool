"""Routes: live mode, one log file of this machine watched as Odoo writes it (`--logfile`). What was appended since
the last look is parsed into new chunks of the file (see olp.Chunk); the chunks before it are kept as they are.
"""

from __future__ import annotations

import os

from flask import jsonify, request

from .. import profiler as olp
from .loading import _add_file, _file_json
from .server import app
from .state import CHUNKS, FCHUNKS, FILES, INDEX, LOAD_LOCK, LOCK, LOOPBACK, PAIRS, SLICES, _args, _forget_selections


LIVE_TAIL = 4 << 20     # the last chunk is parsed again with what was appended until it is this big (bytes): a request
                        # and the lines logged during it then stay in one chunk, and the chunks do not pile up


def _whole_lines_end(path, lo, hi):
    """The end of the last complete line in bytes [lo, hi) of `path` (a line still being written waits for the
    next look), or lo when there is none."""
    with open(path, "rb") as fh:
        end = hi
        while end > lo:
            start = max(lo, end - (1 << 20))
            fh.seek(start)
            k = fh.read(end - start).rfind(b"\n")
            if k >= 0:
                return start + k + 1
            end = start
    return lo


_MARK = 64              # bytes just before what was last read: when they change, the file was replaced or rewritten


def _look(path, end):
    """(the file's identity, the _MARK bytes before `end`, whether a log entry starts at `end`): where the last look
    stopped. Reading on from there is only right in the same file, unchanged up to there, at the start of an entry
    (not in the middle of a line still being written when it was read, or of a traceback)."""
    st = os.stat(path)
    with open(path, "rb") as fh:
        fh.seek(max(0, end - _MARK))
        mark = fh.read(min(end, _MARK))
        line = fh.readline(400)
    entry = end == 0 or (mark.endswith(b"\n") and line.endswith(b"\n") and
                         olp._parse_header_g(line.decode("utf-8", "replace").rstrip("\r\n")) is not None)
    return (st.st_dev, st.st_ino), mark, entry


@app.post("/api/live")
def api_live_start():
    """Watch one plain log file of this machine: {"path": ...} -> the file, as /api/files lists it. It is read where
    it is (never copied), so only a browser on this machine may name one."""
    if request.remote_addr not in LOOPBACK:
        return jsonify({"error": "live mode reads a file of the machine logtool runs on: only from that machine"}), 403
    path = (request.get_json(silent=True) or {}).get("path")
    if not isinstance(path, str) or not path.strip():
        return jsonify({"error": "the path of a log file is required"}), 400
    path = os.path.abspath(os.path.expanduser(path.strip()))
    if not os.path.isfile(path):
        return jsonify({"error": f"{path}: no such file"}), 400
    if path.lower().endswith((".gz", ".bz2", ".json")):
        return jsonify({"error": "live mode watches a plain log file, the one Odoo writes (--logfile)"}), 400
    if olp.sq_sniff(path, os.path.basename(path)):
        return jsonify({"error": "live mode watches an Odoo log, not a PostgreSQL slow-query log"}), 400
    st = os.stat(path)
    rec = _add_file(path, os.path.basename(path), False)
    rec["live"], rec["live_id"] = True, (st.st_dev, st.st_ino)
    return jsonify(_file_json(rec))


@app.post("/api/live/<fid>")
def api_live_poll(fid):
    """Read what was appended to a watched file since the last look: {"changed": bool, "gen": how many times it was
    read (a page that analyzed an earlier one is behind)}. A file that shrank, or was replaced (rotated), is read
    again from its start. LOCK and LOAD_LOCK are never held together here (others take them in the other order)."""
    with LOCK:
        f = FILES.get(fid)
        old = CHUNKS.get(fid)
    if f is None or not f.get("live"):
        return jsonify({"error": "not a watched file"}), 404
    same = lambda: jsonify({"changed": False, "gen": f.get("gen", 0)})   # noqa: E731
    if not old:                                      # not read yet: the next analysis reads it whole
        return same()
    try:
        size = os.path.getsize(f["path"])
        end = old[-1].end
        ident, mark, entry = _look(f["path"], min(end, size))
    except OSError:
        return jsonify({"error": f"{f['path']} is no longer on disk"}), 410
    if size < end or f.setdefault("live_id", ident) != ident or f.setdefault("live_mark", mark) != mark:
        keep, lo, end = [], 0, 0                     # rotated, truncated or rewritten: from the start
    elif old[-1].end - old[-1].start < LIVE_TAIL or not entry:
        keep, lo = old[:-1], old[-1].start           # the last chunk again: small, or it ends inside an entry
    else:
        keep, lo = old, end
    hi = _whole_lines_end(f["path"], end, size)
    if hi <= end and end:
        return same()
    new = {}
    with LOAD_LOCK:                                  # one parse at a time (and none while the database to read changes)
        prof = olp.profile_files(_args(), [f["path"]], spans={f["path"]: (lo, hi)}, chunks=new)
    try:
        ident, mark, _ = _look(f["path"], hi)
    except OSError:
        return jsonify({"error": f"{f['path']} is no longer on disk"}), 410
    with LOCK:
        if CHUNKS.get(fid) is not old:               # unloaded, reset or read again meanwhile
            return same()
        CHUNKS[fid] = keep + new.get(f["path"], [])
        INDEX[fid] = [e for e in INDEX.get(fid) or [] if e[0] < lo] + (prof.index.get(f["path"]) or [])
        f["size"], f["gen"], f["live_id"], f["live_mark"] = hi, f.get("gen", 0) + 1, ident, mark
        f["usable"] = any(p.header_ok for c in CHUNKS[fid] for p in c.parts.values())
        f["problem"] = prof.errors.get(f["path"]) or (None if f["usable"] else "no Odoo log lines recognised yet")
        for cache in (SLICES, FCHUNKS):
            for key in [k for k in cache if k[0] == fid]:
                cache.pop(key, None)
        PAIRS[0] = None
        _forget_selections()
        return jsonify({"changed": True, "gen": f["gen"]})


@app.delete("/api/live/<fid>")
def api_live_stop(fid):
    """Stop watching a file: it stays loaded as it was last read."""
    with LOCK:
        f = FILES.get(fid)
        if f is None:
            return jsonify({"error": "unknown file"}), 404
        f["live"] = False
    return jsonify({"ok": True})
