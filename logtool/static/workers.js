"use strict";

/* The whole server's workers and events (olp.Load, every database). The workers' chart (a Gantt chart, the Workers
 * tab of the Server events form, openEvList): one row per worker process (per worker slot over long spans, see
 * web/workers.py), minute by minute, and over 6 hours or less every call; a worker killed at its time limit ends
 * with a red ✕, the request it was stuck in hatched up to the kill; when the server or its database was down, a
 * band. The Server events form (General Info's Server events card, List): one row per kind of event, and the requests stalled; click
 * one for its form (openEvKind): its numbers and every event of the kind, each opening its own form with the raw log
 * lines (openEvent); right-click events to select several, which both charts mark and the domain writes
 * (["event", "in", ...]).
 * The Cron workers tab: the same chart for the cron runs alone, one row per process that ran crons, colored by the
 * database each run was for.
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

// the two charts: the Workers tab (every call) and the Cron workers tab (cron runs, colored by database)
const WVIEWS = [{body: "#workersBody", count: "#workersCount", cron: false}, {body: "#cronBody", count: "#cronCount", cron: true}];
let workersSeq = 0, workersCache = {};             // body id -> {key, data}
const famHue = f => { let h = 0; for (const c of f || "") h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const famColor = (f, a = 1) => f === "cron" ? `hsla(30 80% 60% / ${a})` : `hsla(${famHue(f)} 55% 62% / ${a})`;
// the span the panel shows: the focus, else the time interval (A when comparing), else the whole log
const workersSpan = () => state.focus ? {from: state.focus.from, to: state.focus.to} : state.interval;
// what a killed worker logged during the request it died in, and the last line it logged (the parser keeps them
// with the kill): the why
const duringHtml = lines => lines && lines.length ? `<br><br><b>It logged last, before the kill:</b><br>` + lines.map(l => esc(l)).join("<br>") : "";

// the workers' chart: read from the log (not in an export), in the Server events form's Workers tab
const workersOk = () => !!state.data && !state.data.imported && !!state.data.window && !SNAP;
function renderWorkers() {
    for (const v of WVIEWS) {
        const el = $(v.body);
        if (!workersOk() || !el || el.closest("[hidden]")) continue;     // drawn when its tab shows
        const p = selectionParams(workersSpan());
        for (const k of ["ff", "xd", "ip"]) p.delete(k);              // the whole server: no filter applies
        if (v.cron) p.set("cron", "1");
        const key = p.toString(), cached = workersCache[v.body];
        if (cached && cached.key === key) { drawWorkers(cached.data, v); continue; }
        const seq = v.seq = ++workersSeq;
        el.innerHTML = selEventsHead() + `<div class="sub loading">Loading…</div>`;
        api("/api/workers?" + p).then(d => {
            if (seq !== v.seq) return;
            workersCache[v.body] = {key, data: d};
            drawWorkers(d, v);
        }).catch(e => {
            if (seq === v.seq) $(v.body).innerHTML = `<div class="sub err">Could not load the workers: ${esc(e.message)}</div>`;
        });
    }
}

// the selected server events, at the top of the panel: one chip each (✕ deselects it), zoom to them, deselect all
function selEventsHead() {
    if (!state.selEvents.length) return "";
    const rows = new Map(serverEvents().map((e, i) => [evKey(e[0], e[1], e[2]), i]));
    const chips = state.selEvents.map(([st, kind, pid], i) => {
        const at = rows.get([st, kind, pid].join("\x1f")), e = serverEvents()[at], [label, color] = EVENT_KIND[kind] || [kind, "#9aa4b2"];
        return `<span class="evchip" style="--c:${color}"${e ? ` data-open-ev="${at}"` : ""} data-tip="${esc(e ? esc(e[4]) + duringHtml(e[5]) : "not in the loaded logs")}"><span style="color:${color}">▼</span>` +
            `<b>${esc(label)}</b> ${fStamp(st)} · worker ${esc(pid)}<button data-ev-off="${i}" title="Deselect this event">✕</button></span>`;
    }).join("");
    return `<div class="wsel" style="--c:#5b8def">${chips}<button class="btn ghost" id="evZoom" title="The time interval: from the first selected event to the last, ±5 minutes">Zoom to selected</button>` +
        `<button class="btn ghost" id="evDeselect">Deselect all</button></div>`;
}

// the Cron workers subtitle: how many ran at once, and how many processes took turns in those slots (a cron worker
// killed at its time limit, or recycled, is replaced by a new process)
function cronCount(d, procs) {
    const slots = plural(d.cron_slots, "cron worker slot");
    if (procs <= d.cron_slots) return slots;
    const killed = new Set(d.kills.map(k => k[0])).size;
    return `${slots}, ${nf0.format(procs)} successive processes (${killed ? `${nf0.format(killed)} killed and respawned` : "recycled and respawned"})`;
}

function drawWorkers(d, v) {
    const ws = d.workers, head = selEventsHead(), body$ = $(v.body);
    // the cron chart: a color per database, in the order of how long their crons ran (golden-angle hues stay apart)
    const dbBusy = {};
    if (v.cron) {
        for (const w of ws) for (const c of w.cells) dbBusy[c[3]] = (dbBusy[c[3]] || 0) + c[1];
        for (const c of d.calls || []) dbBusy[c[4]] = (dbBusy[c[4]] || 0) + c[2];
    }
    const dbHue = Object.fromEntries(Object.entries(dbBusy).sort((a, b) => b[1] - a[1]).map(([db], i) => [db, (i * 137.5) % 360]));
    // databases picked: their runs in one color, every other database's in gray (do the picked ones get to run?)
    const picked = v.cron && state.excluded.size > 0;
    const color = (f, a = 1) => picked ? (state.excluded.has(f) ? `rgba(130,138,150,${a})` : `rgba(91,141,239,${a})`)
        : v.cron ? `hsla(${dbHue[f] || 0} 60% 60% / ${a})` : famColor(f, a);
    const what = v.cron ? "database" : "longest";
    if (v.cron) cronDbTable(color, {from: d.from, to: d.to});
    const evAt = new Map(serverEvents().map((e, i) => [e[1] + "|" + e[2] + "|" + evSecs(e[0]), i]));
    const evAttr = (kind, pid, t) => { const i = evAt.get(kind + "|" + pid + "|" + Math.floor(t)); return i === undefined ? "" : ` data-open-ev="${i}"`; };
    const procs = ws.reduce((n, w) => n + w.pids.length, 0);
    $(v.count).textContent = v.cron ? cronCount(d, procs)
        : d.slots ? `${plural(ws.length, "worker slot")} · ${plural(procs, "process", "processes")}` : plural(ws.length, "worker process", "worker processes");
    if (!ws.length) { body$.innerHTML = head + `<div class="sub">No ${v.cron ? "" : "request or "}cron run in this span.</div>`; return; }
    const LW = d.slots ? 70 : 110, RM = 24, RH = d.calls ? 18 : 14;
    const W = Math.max(600, (body$.clientWidth || 1100) - 32), pw = W - LW - RM;
    const x = t => LW + pw * (Math.min(d.to, Math.max(d.from, t)) - d.from) / (d.to - d.from);
    const H = ws.length * RH + 26, body = H - 22, fams = {};
    let out = `<defs><pattern id="wstuckp" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
        `<rect width="6" height="6" fill="rgba(255,92,92,.25)"/><line x1="0" y1="0" x2="0" y2="6" stroke="#ff5c5c" stroke-width="2"/></pattern>` +
        `<pattern id="wdumpp" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">` +
        `<rect width="6" height="6" fill="rgba(79,209,197,.22)"/><line x1="0" y1="0" x2="0" y2="6" stroke="#4fd1c5" stroke-width="2"/></pattern></defs>`;
    const down = d.down.filter(x => x[0] !== "stall");                // the requests stalled: in the Server events form
    for (const [kind, a, b] of down) {                                 // the server or its database was down: a band
        const [label, color] = DOWN_KIND[kind];
        out += `<rect class="wdown" x="${x(a)}" y="0" width="${Math.max(2, x(b) - x(a))}" height="${body}" fill="${color}" ` +
               `data-tip="${esc(`<b>${esc(label)}</b><br>${fTsTz(a)} → ${fTsTz(b)}`)}"/>`;
    }
    const killed = new Set(d.kills.map(k => k[0]));
    ws.forEach((w, i) => {
        const y = i * RH, label = d.slots ? w.lane : `${w.kind === "cron" ? "cron" : "HTTP"} ${w.pids[0]}`;
        out += `<text class="wlbl${killed.has(w.pids[0]) && !d.slots ? " killed" : ""}" x="${LW - 8}" y="${y + RH - 4}" text-anchor="end" ` +
               `data-tip="${esc(`${w.pids.length > 1 ? `${w.pids.length} processes, one after the other: ${w.pids.join(", ")}` : "process " + w.pids[0]}<br>${plural(w.calls, "call")} · busy ${fDur(w.busy_s)}`)}">${esc(label)}</text>` +
               `<line x1="${LW}" x2="${W - RM}" y1="${y + RH}" y2="${y + RH}" stroke="#2a2f38"/>`;
        if (d.calls) return;
        let prev = null;
        for (const [m, busy, calls, fam, pid] of w.cells) {          // a column per bucket: how busy, and with what
            const x0 = x(m * 60), x1 = x((m + d.base) * 60), a = Math.min(1, busy / (d.base * 60));
            fams[fam] = (fams[fam] || 0) + busy;
            if (d.slots && prev !== null && pid !== prev)            // another process takes the slot from here
                out += `<line class="wsep" x1="${x0}" x2="${x0}" y1="${y}" y2="${y + RH}"/>`;
            prev = pid;
            out += `<rect x="${x0}" y="${y + 1}" width="${Math.max(1, x1 - x0 - 0.5)}" height="${RH - 2}" fill="${color(fam, 0.15 + 0.85 * a)}" ` +
                   `data-tip="${esc(`<b>process ${esc(pid)}</b> · ${fTsTz(m * 60)}<br>busy ${fPct(100 * a)} of ${fSize(d.base)} · ${plural(calls, v.cron ? "cron run" : "call")} ended<br>${what}: ${esc(fam)}`)}"/>`;
        }
    });
    for (const [pid, start, secs, op, fam, db] of d.calls || []) {  // every call, as long as it ran
        const i = d.lane_of[pid];
        if (i === undefined) continue;
        fams[fam] = (fams[fam] || 0) + secs;
        const x0 = x(start), x1 = x(start + secs);
        out += `<rect class="link" data-open-op="${esc(op)}" x="${x0}" y="${i * RH + 2}" width="${Math.max(1, x1 - x0)}" height="${RH - 4}" fill="${color(fam)}" ` +
               `data-tip="${esc(`<b>${esc(op)}</b><br>process ${esc(pid)} · ${esc(db)} · ${fTsTz(start)} · ${fMs(1000 * secs)}<br>click for the operation's details`)}"/>`;
    }
    const dense = denseKinds(serverEvents(), d.from, d.to), ticked = new Set();
    for (const [st, kind, pid] of serverEvents()) {                   // the kinds marked (as on the histogram), and the selected ones, bold
        const t = evSecs(st), picked = isSelEvent(st, kind, pid);
        if (t < d.from || t > d.to || (!picked && (kind === "kill" || !state.markers.has(kind)))) continue;   // a kill has its ✕ already
        if (dense.has(kind) && !picked) {                            // too many to draw across: short ticks along the top
            const k = kind + Math.round(x(t));
            if (!ticked.has(k)) { ticked.add(k); out += `<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="6" stroke="${EVENT_KIND[kind][1]}"/>`; }
            continue;
        }
        out += `<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="${body}" stroke="${EVENT_KIND[kind][1]}" stroke-width="${picked ? 2.5 : 1}" opacity="${picked ? 1 : 0.55}"/>`;
    }
    for (const [pid, t, from, msg, during] of d.kills) {              // killed: the request it was stuck in, then ✕
        const i = d.lane_of[pid];
        if (i === undefined || (state.killLast.length && !evAttr("kill", pid, t))) continue;   // narrowed out by its last line
        const y = i * RH, cx = x(t), cpu = /CPU/.test(msg), lim = +((msg.match(/timeout after (\d+)s|CPU time limit \((\d+)\)/) || []).slice(1).find(Boolean) || 0);   // olp.KILL_LIMIT
        const when = from === null ? "" : cpu && lim && from < t - lim
            ? `It started between ${fTsTz(from)} (its last call ended) and ${fTsTz(t - lim)} (${lim} s of CPU before the kill).`
            : `It started about ${fTsTz(from)}${cpu || !lim ? "" : ` (the ${lim} s limit before the kill)`}.`;
        if (from !== null && from < t)
            out += `<rect x="${x(from)}" y="${y + 2}" width="${Math.max(2, cx - x(from))}" height="${RH - 4}" fill="url(#wstuckp)" ` +
                   `data-tip="${esc(`<b>stuck until killed</b> · process ${esc(pid)}<br>${esc(msg)}<br>${when} Its request never ended, so the log has no access line for it.` + duringHtml(during))}"/>`;
        out += `<path class="wkill" d="M${cx - 4},${y + 3} L${cx + 4},${y + RH - 3} M${cx + 4},${y + 3} L${cx - 4},${y + RH - 3}"${evAttr("kill", pid, t)} ` +
               `data-tip="${esc(`<b>killed</b> · ${fTsTz(t)}<br>${esc(msg)}` + duringHtml(during) + "<br>click for its log lines")}"/>`;
    }
    for (const [pid, t, from, msg, frames, idle] of d.dumps) {        // a stack dump: what it was running, since when
        const i = d.lane_of[pid];
        if (i === undefined) continue;
        const y = i * RH, cx = x(t), tip = `<b>stack dump</b> · ${fTsTz(t)} · process ${esc(pid)}<br>${esc(msg)}` +
            (frames.length ? `<br><br><b>${idle ? "Last frames" : "Where it was"}:</b><br>` + frames.map(f => esc(f)).join("<br>") : "");
        if (!idle && from !== null && from < t)
            out += `<rect x="${x(from)}" y="${y + 2}" width="${Math.max(2, cx - x(from))}" height="${RH - 4}" fill="url(#wdumpp)" data-tip="${esc(tip)}"/>`;
        out += `<path class="wdump" d="M${cx},${y + 2} L${cx + 5},${y + RH / 2} L${cx},${y + RH - 2} L${cx - 5},${y + RH / 2} Z"${evAttr("dump", pid, t)} data-tip="${esc(tip + "<br>click for its log lines")}"/>`;
    }
    for (let k = 0; k <= 6; k++) {                                   // time labels: 7 across, inside the panel
        const t = d.from + (d.to - d.from) * k / 6;
        out += `<text class="wtime" x="${x(t)}" y="${H - 6}" text-anchor="${k === 0 ? "start" : k === 6 ? "end" : "middle"}">${fTsTz(t)}</text>`;
    }
    const two = Object.keys(fams).filter(f => !state.excluded.has(f)).sort();       // picked: the two colors
    const legend = (picked ? `<span class="wleg"><i style="background:${color(two[0])}"></i>${esc(two.length === 1 ? two[0] : "the databases picked")}</span>` +
                             `<span class="wleg"><i style="background:${color([...state.excluded][0])}"></i>every other database</span>`
        : Object.entries(fams).sort((a, b) => b[1] - a[1]).slice(0, v.cron ? 20 : 10).map(([f]) =>
        `<span class="wleg"><i style="background:${color(f)}"></i>${esc(f)}</span>`).join("")) +
        (d.kills.length ? `<span class="wleg"><i class="wleg-stuck"></i>stuck until killed (✕)</span>` : "") +
        (d.dumps.length ? `<span class="wleg"><i class="wleg-dump"></i>running at a stack dump (◆)</span>` : "") +
        [...new Set(down.map(x => x[0]))].map(k => `<span class="wleg"><i style="background:${DOWN_KIND[k][1]};opacity:.5"></i>${esc(DOWN_KIND[k][0])}</span>`).join("");
    body$.innerHTML = head +
        `<div class="sub srcnote">${picked ? "Cron runs only: the databases picked in blue, every other in gray"
            : v.cron ? "Cron runs only, colored by the database they ran for"
            : d.capacity ? `At most ${plural(d.capacity, "HTTP worker")} ended a call in the same minute`
            : ws.some(w => w.kind === "http" && w.calls) ? "Threaded server, or one worker: no worker count" : "No HTTP call ended in this span"}. ` +
        (d.slots ? `${nf0.format(procs)} processes, too many for a row each: one row per worker slot, a process taking the row of one that ended before it (a white tick where it changes). Narrow the span to see one row per process. `
                 : `One row per worker process. `) +
        (d.calls ? `Every ${v.cron ? "cron run" : "call"} of the span, as long as it ran; click one for its operation.`
                 : `Each cell: how busy the worker was (darker: busier) and the ${v.cron ? "database" : "type"} of its longest ${v.cron ? "run" : "call"}. ` +
                   (d.calls_cut ? `The span has ${nf0.format(d.calls_cut)} calls, too many to draw each: narrow it to see every call.`
                                : `Focus on 6 hours or less to see every call.`)) +
        `</div><div class="wlegend">${legend}</div><div class="hist-scroll"><svg class="workers" viewBox="0 0 ${W} ${H}" style="width:100%">${out}</svg></div>`;
}

// the Cron workers tab's table: every database's successful and failed cron runs per day, on average over the span
// shown (/api/cron_days: every database, whatever is picked). While comparing: A, B and the change, for each. Never
// a total, never a column per day. The swatch: the database's color in the chart. span: the chart's, when no
// interval is picked.
let cronDaysSeq = 0, cronDaysCache = {};          // query -> answer
function cronDbTable(color, span) {
    if (!$("#cronDbTbl")) return;
    const sides = comparing() ? [["A", state.interval], ["B", state.cmp]] : [["", workersSpan()]];
    const keys = sides.map(([, iv]) => { const p = selectionParams(iv); p.delete("exclude_db"); for (const k of ["ff", "xd", "ip"]) p.delete(k); return p.toString(); });
    const draw = () => drawCronDays(sides.map(([s, iv], i) => [s, iv || span, cronDaysCache[keys[i]]]), color);
    if (keys.every(k => cronDaysCache[k])) return draw();
    const seq = ++cronDaysSeq;
    $("#cronDbTbl").innerHTML = `<tbody><tr><td class="sub loading">Loading…</td></tr></tbody>`;
    Promise.all(keys.filter(k => !cronDaysCache[k]).map(k => api("/api/cron_days?" + k).then(d => { cronDaysCache[k] = d; }))).then(() => {
        if (seq === cronDaysSeq) draw();
    }).catch(e => {
        if (seq === cronDaysSeq) $("#cronDbTbl").innerHTML = `<tbody><tr><td class="sub err">Could not load the cron runs: ${esc(e.message)}</td></tr></tbody>`;
    });
}

// sides: [[side ("", "A" or "B"), its interval {from, to}, {days, dbs}]]
function drawCronDays(sides, color) {
    const cmp = sides.length > 1, red = "#ef5350";
    const per = sides.map(([, , d]) => new Map(d.dbs));              // per side: db -> {day: [ok, failed]}
    const rate = (i, db) => {                                         // a side's [ok, failed] per day on average
        const iv = sides[i][1], days = Math.max(1 / 1440, (iv.to - iv.from) / 86400);
        return Object.values(per[i].get(db) || {}).reduce((t, [o, f]) => [t[0] + o / days, t[1] + f / days], [0, 0]);
    };
    const runs = db => per.reduce((n, m) => Object.values(m.get(db) || {}).reduce((n, [o, f]) => n + o + f, n), 0);
    const dbs = [...new Set(sides.flatMap(([, , d]) => d.dbs.map(r => r[0])))].sort((a, b) => runs(b) - runs(a) || a.localeCompare(b));
    const what = [["successful", TONE.calls, "Cron runs that ended well"],
                  ["failed", red, "Cron runs that ended &quot;failed&quot;, were killed, or logged an ERROR / CRITICAL while they ran"]];
    const num = (v, c) => `<td><span${v ? ` style="color:${c}"` : ""}>${nf1.format(v)}</span></td>`;
    const head = what.map(([w, , tip]) => cmp
        ? sides.map(([s]) => `<th data-tip="${tip}, per day on average over interval ${s}."><span class="cmp${s.toLowerCase()}">${s}</span> ${w} / day</th>`).join("") +
          `<th data-tip="The change from A to B in ${w} runs per day.">Δ ${w} / day</th>`
        : `<th data-tip="${tip}, per day on average over the span shown.">${w} / day</th>`).join("");
    const rows = dbs.map(db => {
        const r = sides.map((_, i) => rate(i, db));
        return `<tr><td class="l"><span class="wleg"><i style="background:${color(db)}"></i></span>${esc(db)}</td>` +
            what.map(([, c], k) => r.map(x => num(x[k], c)).join("") + (cmp ? `<td>${dTxt(r[0][k], r[1][k], nf1f)}</td>` : "")).join("") + "</tr>";
    }).join("") || `<tr><td class="empty" colspan="2">No cron run in this span</td></tr>`;
    $("#cronDbTbl").innerHTML = `<thead><tr><th class="l">database</th>${head}</tr></thead><tbody>${rows}</tbody>`;
}

// ---- the Server events form: one row per kind of event, and the requests stalled; click one for its form ----
// the side ("A", "B", or "" when not comparing) of a second in the time interval(s) shown, else null
function evSide(t) {
    const ivs = comparing() ? [["A", state.interval], ["B", state.cmp]] : state.interval ? [["", state.interval]] : [["", null]];
    return (ivs.find(([, iv]) => !iv || (t >= iv.from && t < iv.to)) || [null])[0];
}
// a span [a, b) overlapping the time interval(s) shown
const spanShown = (a, b) => (comparing() ? [state.interval, state.cmp] : [state.interval]).some(iv => !iv || (a < iv.to && b > iv.from));

const STALL = "stall";                                             // not a logged event: minutes the requests stalled
const EV_ORDER = ["kill", "restart", "modules", "recycle", "dump", STALL];
const kindLabel = k => k === STALL ? "requests stalled" : (EVENT_KIND[k] || [k])[0];
const kindColor = k => k === STALL ? DOWN_KIND.stall[1] : (EVENT_KIND[k] || [, "#9aa4b2"])[1];
// the events of one kind in the span shown, [event, its index in serverEvents()]; the kills narrowed by their last line
const kindEvents = kind => serverEvents().map((e, i) => [e, i]).filter(([e]) => e[1] === kind && evSide(evSecs(e[0])) !== null);
// the requests stalled in the span shown: [from s, to s, minutes] (see _stalls in parser/workers.py)
const stallSpans = () => downSpans().filter(x => x[0] === STALL && spanShown(x[1], x[2])).map(x => x.slice(1));

// one kind's numbers: how many, how many workers and databases, first and last
function kindStats(kind) {
    if (kind === STALL) {
        const sp = stallSpans();
        return {n: sp.length, minutes: sp.reduce((m, x) => m + x[2], 0), first: sp.length ? fTs(sp[0][0]) : null, last: sp.length ? fTs(sp[sp.length - 1][1]) : null};
    }
    const evs = kindEvents(kind).map(([e]) => e);
    return {n: evs.length, workers: new Set(evs.map(e => e[2])).size, dbs: new Set(evs.map(e => e[3]).filter(d => d && d !== "-")).size,   // "-": logged without one
            first: evs.length ? evs[0][0] : null, last: evs.length ? evs[evs.length - 1][0] : null};
}

// the kinds of event of the span (and the requests stalled), their numbers, how many events in all
function evSummary() {
    const all = allServerEvents();
    const kinds = EV_ORDER.filter(k => k === STALL ? stallSpans().length : k === "kill" ? all.some(e => e[1] === "kill") : kindEvents(k).length);
    const stats = Object.fromEntries(kinds.map(k => [k, kindStats(k)]));
    return {all, kinds, stats, n: kinds.filter(k => k !== STALL).reduce((n, k) => n + stats[k].n, 0)};
}

// General Info's Server events card: how many, of which kinds; List opens the form (openEvList)
function eventsCard() {
    if (!workersOk()) return "";
    const {kinds, stats, n} = evSummary();
    return stat("Server events", nf0.format(n), kinds.map(k => `${kindLabel(k)} ${nf0.format(stats[k].n)}`).join(" · ") || "none in this span",
        "The whole server, every database: workers killed, restarts, registry loads, recycled workers, stack dumps, the requests stalled. List opens one row per kind and the workers' chart.",
        "filtercard", `<button class="btn ghost" id="evOpen">List</button>`);
}

// the Server events form: one row per kind of event (each opening its own form), and the workers' chart
function openEvList() {
    if (!workersOk()) return false;
    pushForm();
    form = {kind: "evlist"};
    raw.seq++;
    const tabs = [{id: "evlist", label: "Events", html: `<div class="pane-card"><div class="sub">the whole server, every database · one row per kind of event · ` +
                      `click one for its events</div><div class="table-wrap"><table id="evTbl" class="static"></table></div></div>`},
                  {id: "workers", label: "Workers", html: `<div class="pane-card"><div class="sub">the whole server, every database · one row per worker ` +
                      `process (per slot over long spans) · <span id="workersCount"></span></div><div id="workersBody"></div></div>`},
                  {id: "cronworkers", label: "Cron workers", html: `<div class="pane-card"><div class="sub">the whole server, every database · one row per ` +
                      `process that ran crons (per slot over long spans), colored by database · <span id="cronCount"></span></div><div id="cronBody"></div></div>` +
                      `<div class="pane-card"><div class="sub">cron runs per day of every database in the logs (the log's clock), whatever databases are picked; the time interval applies · successful and failed runs per day on average over the span; while comparing, in A, in B and the change · failed: ended "failed", killed, or logged an ERROR while it ran</div>` +
                      `<div class="table-wrap"><table id="cronDbTbl" class="static"></table></div></div>`}];
    showForm("Server events", `<div class="mhead"><span class="badge b-mixed">server events</span><span class="sub" id="eventsCount"></span></div>` +
        `<div class="experimental"><b>Experimental.</b> The server events, downtime, workers and cron workers are inferred from what the log ` +
        `happens to say, which differs between Odoo versions and hostings: some events may be missed or misread. Check the raw log lines ` +
        `before drawing conclusions.</div>`, tabs, "event");
    renderEventsPanel();
    renderWorkers();
    return true;
}

// the Server events form's table
function renderEventsPanel() {
    if (!workersOk() || !$("#evTbl")) return;
    const {all, kinds, stats, n} = evSummary();
    $("#eventsCount").textContent = plural(n, "event") + (state.interval ? " in the time interval" : " in the whole log");
    const cut = (state.data.hist && state.data.hist.events_cut) || {};
    const rows = kinds.map(k => {
        const st = stats[k], dash = `<td class="na">–</td>`;
        const note = k === "kill" && state.killLast.length ? `narrowed to the kills after ${plural(state.killLast.length, "last line")}`
            : k === STALL ? `${plural(st.minutes, "minute")} in all: under 20% of the usual requests a minute`
            : cut[k] ? `${nf0.format(all.filter(e => e[1] === k).length)} of the ${nf0.format(cut[k])} sent, spread over the span` : "";
        return `<tr class="evrow link" data-ev-kind="${k}"><td class="l"><span style="color:${kindColor(k)}">${k === STALL ? "■" : "▼"}</span> <b>${esc(kindLabel(k))}</b></td>` +
            `<td style="color:${TONE.calls}">${nf0.format(st.n)}</td>` + (k === STALL ? dash + dash : `<td>${nf0.format(st.workers)}</td>${st.dbs ? `<td>${nf0.format(st.dbs)}</td>` : dash}`) +
            `<td class="l">${fStamp(st.first)}</td><td class="l">${fStamp(st.last)}</td><td class="l sub">${esc(note)}</td></tr>`;
    }).join("") || `<tr><td class="empty" colspan="7">No server event in this span</td></tr>`;
    $("#evTbl").innerHTML = `<thead><tr><th class="l">event</th><th data-tip="Events of this kind in the span (the requests stalled: spans of stalled minutes).">count</th>` +
        `<th>workers</th><th>databases</th><th class="l">first</th><th class="l">last</th><th class="l"></th></tr></thead><tbody>${rows}</tbody>`;
}

// ---- the form of one kind of event: its numbers, and every event of the kind (the kills: also their last lines) ----
const EV_CHUNK = 200;                                              // events listed at first; more on "Load more"
const isKindForm = kind => form && form.kind === "evkind" && (kind === undefined || form.ev === kind);

function openEvKind(kind) {
    if (!state.data) return false;
    const same = isKindForm(kind);
    pushForm();
    form = {kind: "evkind", ev: kind, sort: same ? form.sort : ["pct", -1], keys: [], shown: same ? form.shown : EV_CHUNK};
    raw.seq++;
    const tabs = [{id: "events", label: kind === STALL ? "Spans" : "Events", html: `<div class="pane-card" id="evKindBody"></div>`}];
    if (kind === "kill") tabs.push({id: "last", label: "Last logged lines", html: `<div class="pane-card" id="killsBody"></div>`});
    showForm(kindLabel(kind)[0].toUpperCase() + kindLabel(kind).slice(1), `<div id="evKindSheet"></div>`, tabs, kind === "kill" ? "ERROR" : "event");
    renderEvKind();
    return true;
}

function renderEvKind() {
    if (!isKindForm() || !$("#evKindBody")) return;
    const kind = form.ev, st = kindStats(kind), f = (k, val) => `<div class="fact"><span class="k">${k}</span><span class="val">${val}</span></div>`;
    const where = state.interval ? "in the time interval" : "in the whole log";
    $("#evKindSheet").innerHTML = `<div class="mhead"><span class="badge" style="background:${kindColor(kind)};color:#111">${esc(kindLabel(kind))}</span>` +
        `<span><b>${nf0.format(st.n)}</b> ${kind === STALL ? (st.n === 1 ? "span" : "spans") : st.n === 1 ? "event" : "events"}</span>` +
        `<span class="sub">${where}, every database: workers are shared</span></div><div class="facts">` +
        (kind === STALL ? f("Stalled minutes", nf0.format(st.minutes)) + f("Longest", plural(Math.max(0, ...stallSpans().map(x => x[2])), "minute"))
            : f("Workers", nf0.format(st.workers)) + f("Databases", nf0.format(st.dbs))) +
        f("First", fStamp(st.first)) + f("Last", fStamp(st.last)) + `</div>` +
        (kind === "kill" && state.killLast.length ? `<div class="sub">Item filter: the kills after ${plural(state.killLast.length, "last line")} ` +
            `(see <i>Last logged lines</i>) <button class="btn ghost" id="klClear">Clear</button></div>` : "");
    if (kind === STALL) {
        const sp = stallSpans();
        $("#evKindBody").innerHTML = !sp.length ? `<div class="sub">The requests never stalled in this span.</div>` :
            `<div class="sub srcnote">Minutes with under 20% of the requests of the median of the 15 minutes before (when that is 20 a minute ` +
            `or more): the log goes on, but the workers are all held up. Stalled minutes less than two minutes apart make one span.</div>` +
            `<div class="table-wrap formtbl"><table class="static"><thead><tr><th class="l">from</th><th class="l">to</th><th>stalled minutes</th></tr></thead><tbody>` +
            sp.map(([a, b, n]) => `<tr><td class="l">${fTs(a)}</td><td class="l">${fTs(b)}</td><td style="color:${TONE.calls}">${nf0.format(n)}</td></tr>`).join("") +
            `</tbody></table></div>`;
        return;
    }
    const evs = kindEvents(kind), shown = Math.min(form.shown, evs.length), cmp = comparing();
    $("#evKindBody").innerHTML = !evs.length ? `<div class="sub">No ${esc(kindLabel(kind))} event in this span.</div>` :
        `<div class="sub srcnote">Every event of the kind, in time order. Click one for its form and the raw log lines around it; right-click to select it ` +
        `(the histogram and the workers' chart mark it).</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr>${cmp ? "<th>side</th>" : ""}<th class="l">time</th><th class="l">worker</th>` +
        `<th class="l">database</th><th class="l">message</th></tr></thead><tbody>` +
        evs.slice(0, shown).map(([e, i]) => {
            const [st_, k, pid, db, msg, during] = e, sd = evSide(evSecs(st_));
            return `<tr class="evrow link${isSelEvent(st_, k, pid) ? " picked" : ""}" data-event-i="${i}">` +
                (cmp ? `<td><span class="cmp${sd.toLowerCase()}">${sd}</span></td>` : "") +
                `<td class="l">${fStamp(st_)}</td><td class="l">${esc(pid)}</td><td class="l">${esc(db === "-" ? "none" : db)}</td><td class="l">${esc(msg)}` +
                (during && during.length ? `<div class="evdur" title="What the worker logged last, before the kill: during the request it was killed in, and its very last line">${during.map(l => esc(l)).join("<br>")}</div>` : "") +
                `</td></tr>`;
        }).join("") + `</tbody></table></div>` +
        (evs.length > shown ? `<button class="btn ghost loadmore" data-ev-more="1">Load more <span class="sub">(${nf0.format(shown)} of ${nf0.format(evs.length)} shown)</span></button>` : "");
    if (kind === "kill") renderKills();
}

function setSelEvents(list) {
    state.selEvents = list;
    renderEventsPanel();
    renderEvKind();                                                  // an open kind's form marks them
    if (!state.hidden.hist) renderHist();                            // (which draws the workers' chart too)
    else renderWorkers();
    renderStats();                                                   // the filter card counts them
    renderFormSelect();
}

document.addEventListener("click", e => {
    const t = e.target;
    if (t.closest("#evDeselect")) return setSelEvents([]);
    const off = t.closest("[data-ev-off]");
    if (off) return setSelEvents(state.selEvents.filter((_, i) => i !== +off.dataset.evOff));
    if (t.closest("#evZoom") && state.selEvents.length) {             // the interval: the selected events ±5 minutes
        const ts = state.selEvents.map(([st]) => evSecs(st));
        return setInterval_(Math.floor(Math.min(...ts) / 60) * 60 - 300, Math.floor(Math.max(...ts) / 60) * 60 + 360);
    }
    const kr = t.closest("[data-ev-kind]");
    if (kr) return openEvKind(kr.dataset.evKind);
    if (t.closest("[data-ev-more]") && isKindForm()) { form.shown += EV_CHUNK; return renderEvKind(); }
    const ks = t.closest("[data-ksort]");
    if (ks && isKindForm("kill")) {                       // the kills form: sort by a column (again: the other way)
        const k = ks.dataset.ksort;
        form.sort = [k, form.sort[0] === k ? -form.sort[1] : k === "key" ? 1 : -1];
        return renderKills();
    }
    const kl = t.closest("[data-kl]");
    if (kl && isKindForm("kill")) {                       // a last line: keep the kills after it, or not any more
        const k = form.keys[+kl.dataset.kl];
        return setKillLast(state.killLast.includes(k) ? state.killLast.filter(x => x !== k) : state.killLast.concat([k]));
    }
    if (t.closest("#klClear")) return setKillLast([]);
    const el = t.closest("tr[data-event-i], [data-open-ev]");
    if (el) openEvent(serverEvents()[+(el.dataset.eventI ?? el.dataset.openEv)]);  // click: its form
});

// ---- "workers killed total": the kills of the span grouped by the last line their worker logged (see last_key in
// parser/scan.py); its rows are the item filter of the kills (the domain's kill_last) ----
function setKillLast(list) {
    state.killLast = list;
    renderEventsPanel();
    if (!state.hidden.hist) renderHist();                            // (which draws the workers' chart too)
    else renderWorkers();
    renderStats();                                                   // the filter card counts them
    renderEvKind();                                                  // (and its last lines)
}

function renderKills() {
    if (!$("#killsBody")) return;
    const kills = allServerEvents().filter(e => e[1] === "kill" && evSide(evSecs(e[0])) !== null), n = kills.length;
    const groups = new Map();
    for (const e of kills) {
        const k = e[6] || "", g = groups.get(k) || {key: k, n: 0, pids: new Set(), last: e[0]};
        g.n++;
        g.pids.add(e[2]);
        g.last = e[0];
        groups.set(k, g);
    }
    const keep = new Set(state.killLast), [sk, dir] = form.sort;
    const rows = [...groups.values()].map(g => Object.assign(g, {pct: n ? 100 * g.n / n : 0, workers: g.pids.size}));
    rows.sort((a, b) => (sk === "key" ? dir * a.key.localeCompare(b.key) : dir * (a[sk] - b[sk])) || a.key.localeCompare(b.key));
    form.keys = rows.map(r => r.key);
    const kept = keep.size ? kills.filter(e => keep.has(e[6] || "")).length : n;
    const note = keep.size ? `<div class="sub">${nf0.format(kept)} of ${plural(n, "kill")} kept: those after the ${plural(keep.size, "last line")} ticked ` +
        `(the events of this form, the workers' chart and the histogram's markers).</div>` : "";
    const th = (k, label, cls) => `<th class="${cls || ""} link" data-ksort="${k}">${label}${sk === k ? (dir < 0 ? " ▼" : " ▲") : ""}</th>`;
    $("#killsBody").innerHTML = !n ? `<div class="sub">No worker was killed in this span.</div>` : note +
        `<div class="sub srcnote">The last line each killed worker logged before its kill: the operation of an access or job line, else its message ` +
        `with numbers replaced by #. Click rows to keep only the kills after them (an item filter); click a column to sort.</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr><th></th>${th("key", "last logged line", "l")}${th("n", "kills")}${th("pct", "% of kills")}` +
        `${th("workers", "workers")}</tr></thead><tbody>` +
        rows.map((r, i) => `<tr class="link${keep.has(r.key) ? " picked" : ""}" data-kl="${i}"><td>${keep.has(r.key) ? "✓" : ""}</td>` +
            `<td class="l">${r.key ? esc(r.key) : `<span class="sub">nothing logged before the kill</span>`}</td>` +
            `<td style="color:${TONE.calls}">${nf0.format(r.n)}</td><td>${fPct(r.pct)}</td><td>${nf0.format(r.workers)}</td></tr>`).join("") +
        `</tbody></table></div>`;
}

document.addEventListener("contextmenu", e => {                      // right-click a row: selected, or not any more
    const tr = e.target.closest("tr[data-event-i]"), ev = tr && serverEvents()[+tr.dataset.eventI];
    if (!ev) return;
    e.preventDefault();
    const was = isSelEvent(ev[0], ev[1], ev[2]);
    toggleSelEvent(ev);
    showTip(was ? "Deselected this event" : "Selected this event: the Workers chart shows it", e.clientX, e.clientY);
    setTimeout(hideTip, 1400);
});

function toggleSelEvent(ev) {
    const k = evKey(ev[0], ev[1], ev[2]);
    setSelEvents(isSelEvent(ev[0], ev[1], ev[2]) ? state.selEvents.filter(x => x.join("\x1f") !== k)
        : state.selEvents.concat([[ev[0].replace("T", " "), ev[1], ev[2]]]));
}

// the form of one server event: what it says, what the worker was doing, and the raw log lines around it
function openEvent(ev) {
    if (!ev || !state.data) return false;
    const [st, kind, pid, db, msg, more] = ev, [label, color] = EVENT_KIND[kind] || [kind, "#9aa4b2"];
    pushForm();
    form = {kind: "event", ev};
    raw.seq++;                                                       // occurrences of the previous form must not land here
    const fact = (k, v) => `<div class="fact"><span class="k">${k}</span><span class="val">${esc(v)}</span></div>`;
    const sheet = `<div class="mhead"><span class="badge" style="background:${color};color:#111">${esc(label)}</span>` +
        `<span><b>${fStamp(st)}</b></span>${selButton()}</div>` +
        `<div class="msg-block"><span class="k">Message</span><pre class="full">${esc(msg)}</pre></div>` +
        `<div class="facts">${fact("Worker", pid)}${fact("Database", db === "-" ? "none" : db)}</div>` +
        (more && more.length ? `<div class="msg-block"><span class="k">${kind === "dump" ? "Where it was" : "What the worker logged last, before the kill"}</span>` +
                               `<pre class="full">${more.map(l => esc(l)).join("\n")}</pre></div>` : "");
    const none = state.data.imported || SNAP;
    showForm("Server event", sheet, [{id: "raw", label: "Raw log lines",
        html: none ? `<div class="pane-card"><div class="sub">An imported summary keeps no log lines.</div></div>` : rawSection()}], kind === "kill" ? "ERROR" : "event");
    if (none) return true;
    const p = selectionParams();
    p.set("stamp", st);
    p.set("kind", kind);
    p.set("pid", pid);
    loadRawLines("/api/event_lines?" + p, 1, false, {});
    return true;
}
