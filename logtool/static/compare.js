"use strict";

/* Comparing two time intervals. The time interval is A (always the earlier of the two) and state.cmp is B; the
 * page then shows the change from A to B (hover a number for A's and B's). Here: setting B (setCompare), the
 * Δ value | Δ % toggle, and the delta versions of the operations table, the selected items, the statistics, the
 * errors and the slow queries. The delta versions of the forms are in compare_form.js.
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

const comparing = () => !!(state.cmp && state.interval && state.data && state.cmpData);
// which interval view(), opRows(), sqData() ... read: "A", or "B" inside onSide(); "delta" while comparing
const showing = () => comparing() ? state.cmpView : "A";
const deltaOn = () => showing() === "delta";
const CMP_COLOR = {A: "#5b8def", B: "#ef8a5a"};

// runs fn as if the page showed one interval, "A" or "B": view(), opRows(), sqData() ... then read that side
function onSide(side, fn) {
    const keep = state.cmpView;
    state.cmpView = side;
    try { return fn(); } finally { state.cmpView = keep; }
}

// A stays the earlier interval: B drawn before it swaps the two
function orderAB() {
    const a = state.interval, b = state.cmp;
    if (a && b && b.from < a.from) { state.interval = b; state.cmp = a; }
}

// both intervals' span, the two shown side by side (see timeline() in web/analysis.py); without B, A itself
function focusTarget() {
    const a = state.interval, b = state.cmp;
    return a && b ? {from: Math.min(a.from, b.from), to: Math.max(a.to, b.to), two: true} : a;
}

// the spans a focus on A and B shows: the two, or one where they overlap or touch (as the server joins them)
function cmpSegs() {
    const [x, y] = [state.interval, state.cmp].sort((p, q) => p.from - q.from);
    return y.from <= x.to ? [[x.from, Math.max(x.to, y.to)]] : [[x.from, x.to], [y.from, y.to]];
}

// B: from, to in seconds (to exclusive), or null to stop comparing. B is cut to the logs first: one outside them
// is refused (it must not swap places with A, see orderAB, and then take A down with it)
function setCompare(from, to) {
    if (from != null && isLive()) return;         // live: no time interval, so nothing to compare
    state.cmpArm = false;
    const w = state.data && state.data.window;
    if (from != null && w) {
        from = Math.max(from, w[0]);
        to = Math.min(to, w[1]);
        if (from >= to) return timeError("B lies outside the loaded logs: pick an interval inside them.");
    }
    state.cmp = from == null || !state.interval ? null : {from, to};
    state.cmpData = null;
    orderAB();
    if (state.focus) setFocus(state.cmp ? focusTarget() : state.interval);   // focused: on both, or on A again
    renderTime();
    if (state.data && !state.hidden.hist) renderHist();
    analyzeSeq++;                                                 // what is in flight answers the old pair: drop it
    clearTimeout(intervalTimer);
    intervalTimer = setTimeout(analyzeNow, 150);
}

function applyCmpInputs() {
    const a = $("#tFrom2").value.trim(), b = $("#tTo2").value.trim();
    if (!a && !b) return setCompare(null);
    const f = parseTs(a), t = parseTs(b);
    if (Number.isNaN(f) || Number.isNaN(t)) return timeError("Use the log format: YYYY-MM-DD HH:MM:SS");
    if (t < f) return timeError("The end is before the start.");
    if (!state.interval) return timeError("Select a time interval (A) first: B is compared with it.");
    state.anchor = null;
    setCompare(f, t + 1);                                         // the "To" second is inclusive
}

// Δ value | Δ %: what the changes show, and what the tables sort by
function setCmpMeasure(m) {
    if (state.cmpMeasure === m) return;
    state.cmpMeasure = m;
    store.set("cmpMeasure", m);
    if (!state.data) return;
    renderAll();
    if (!$("#modal").hidden && form) {                            // an open form shows the same
        const top = $("#mScroll").scrollTop;
        if (reopen(form)) $("#mScroll").scrollTop = top; else closeModal();
    }
}

function renderCmpTop() {
    const iv = state.interval, b = state.cmp;
    $("#ivLabel").textContent = b ? "A" : "Time interval";
    $("#ivLabel").classList.toggle("cmpa", !!b);
    $("#cmpGrp").hidden = !iv || (SNAP && !b);
    $("#tFrom2").value = b ? fTs(b.from) : "";
    $("#tTo2").value = b ? fTs(b.to - 1) : "";
    const tag = $("#ivTag2");
    tag.hidden = !b;
    if (b) tag.textContent = fDur(b.to - b.from);
    $("#clearCmp").hidden = !b;
    $("#cmpMeasure").hidden = !comparing();
    document.querySelectorAll("[data-cmp-measure]").forEach(x => x.classList.toggle("on", x.dataset.cmpMeasure === state.cmpMeasure));
    $("#exportBtn").dataset.tip = EXPORT_TIP + cmpExportNote("summary");
    renderExportTxt();                                            // its tooltip says the same (see TXT_TIP)
}
// the summary and text exports hold one interval: while comparing, A
const EXPORT_TIP = $("#exportBtn").dataset.tip;
const cmpExportNote = what => comparing() ? ` <b>While comparing</b>, the ${what} holds A only.` : "";

/* ---- the change from A to B ------------------------------------------------------------------- */
const nf0f = v => nf0.format(v), nf1f = v => nf1.format(v);
const fRel = v => (v >= 100 ? nf0.format(v) : nf1.format(v)) + "%";
// columns that add up: a row missing on one side counts 0 there (an average has nothing to compare with)
const SUM_KEYS = new Set(["total_s", "pct_of_total_time", "sql_s", "python_s", "calls", "http_5xx", "fails"]);
const PCT_KEYS = new Set(["pct_of_total_time", "pct_sql_within_op", "pct_python_within_op", "fail_pct"]);
const STR_KEYS = new Set(["operation", "family", "app", "bottleneck", "last", "db", "head"]);

// the change from a to b as the toggle measures it: B − A, or how much that is of A (from 0: ±Infinity, "new");
// pct: the values are shares in %, whose change is always in points. null: nothing to compare
function dVal(a, b, pct) {
    if (a == null || b == null) return null;
    if (pct || state.cmpMeasure !== "pct") return b - a;
    return a ? 100 * (b - a) / Math.abs(a) : b > 0 ? Infinity : b < 0 ? -Infinity : 0;
}

// the change, as text: "+120" or "+35%" (the toggle); a share's in points, "+1.2 pp"
function dTxt(a, b, fmt, pct) {
    const d = dVal(a, b, pct);
    if (d == null) return "–";
    if (!d) return `<span class="dz">±0</span>`;
    const s = d > 0 ? "+" : "−";
    if (pct) return s + nf1.format(Math.abs(d)) + " pp";
    if (state.cmpMeasure === "pct") return Math.abs(d) === Infinity ? `<span class="dz">new</span>` : s + fRel(Math.abs(d));
    return s + fmt(Math.abs(d));
}

// A, B and both measures of the change: what hovering a change shows
function dTip(a, b, fmt, pct) {
    const v = x => x == null ? "–" : pct ? fPct(x) : fmt(x);
    if (a == null || b == null || pct) return `A ${v(a)} → B ${v(b)}`;
    const d = b - a, s = d > 0 ? "+" : d < 0 ? "−" : "±";
    return `A ${v(a)} → B ${v(b)} · ${s}${fmt(Math.abs(d))}` + (a ? ` (${s}${fRel(Math.abs(100 * d / a))})` : "");
}

// one table cell of a change; a value on one side only (an average of a new / gone row) is shown as it is, dimmed
function dCell(a, b, fmt, o = {}) {
    const lone = (a == null) !== (b == null);
    const body = lone ? `<span class="dim">${o.pct ? fPct(a ?? b) : fmt(a ?? b)}</span>` : dTxt(a, b, fmt, o.pct);
    return `<td${o.color ? ` style="color:${o.color}"` : ""} data-tip="${esc(dTip(a, b, fmt, o.pct))}">${body}</td>`;
}

// a row of one interval only: new (only in B), gone (only in A), or ? (that interval's list was cut at its top
// rows, so the row may well be in it: its change is not known)
const newGone = p => p.ua || p.ub ? ` <span class="badge dunk" data-tip="Not among the rows ${p.ua ? "A" : "B"} sends (its busiest only), so how it changed is not known.">?</span>`
    : !p.a ? ` <span class="badge dnew" data-tip="Only in B: none in A.">new</span>`
    : !p.b ? ` <span class="badge dgone" data-tip="Only in A: none in B.">gone</span>` : "";

// rows of A and B paired by key: [{a, b, r, ua, ub}], r the row to name it by (B's when both have it); cutA / cutB:
// that side's list holds only its top rows, so a row missing from it is unknown there (ua / ub), not absent
function pairRows(as, bs, keyOf, cutA, cutB) {
    const m = new Map();
    for (const r of as || []) m.set(keyOf(r), {a: r, b: null});
    for (const r of bs || []) {
        const k = keyOf(r), e = m.get(k);
        if (e) e.b = r; else m.set(k, {a: null, b: r});
    }
    return [...m.values()].map(e => Object.assign(e, {r: e.b || e.a, ua: !e.a && !!cutA, ub: !e.b && !!cutB}));
}

// sorted by keyFn (a change, or a text): dir -1 the biggest first (null: nothing to compare, always last)
function dSort(list, keyFn, dir, str) {
    const k = new Map(list.map(p => [p, keyFn(p)]));
    return list.slice().sort((x, y) => {
        const a = k.get(x), b = k.get(y);
        if (str) return String(a ?? "").localeCompare(String(b ?? "")) * dir;
        if (a == null || b == null) return (a == null) - (b == null);
        return (a > b ? 1 : a < b ? -1 : 0) * dir;
    });
}

// a header click: the same column again turns the order around; another starts with the biggest increase (A to Z)
const nextDsort = (cur, k) => cur.key === k ? {key: k, dir: -cur.dir} : {key: k, dir: STR_KEYS.has(k) ? 1 : -1};
const DSORT_TIP = `<span class="scale">Comparing: sorts by the change (Δ value or Δ %, the toggle at the top), the biggest increase first; click again for the biggest decrease.</span>`;
const thSorted = (k, s) => k === s.key ? " sorted" + (s.dir > 0 ? " asc" : "") : "";

/* ---- the operations / apps / types table ------------------------------------------------------- */
let dcache = {};                     // by -> {a, b, pairs, sorted}: paired once per pair of answers
function tablePairs(by) {
    const op = by === "operation";
    const a = op ? state.rowsAll : state.data.view.groups[by], b = op ? state.cmpRows : state.cmpData.view.groups[by];
    const c = dcache[by];
    if (c && c.a === a && c.b === b) return c;
    // operation rows are each side's busiest MAX_ROWS: past that, a row missing from a side may be in it
    const cut = (rows, v) => op && v.stats.operations > (rows || []).length;
    return (dcache[by] = {a, b, sorted: {},
        pairs: pairRows(a, b, r => groupName(r, by), cut(a, state.data.view), cut(b, state.cmpData.view))});
}

function rowVal(r, key, by, denom) {
    if (!r) return null;
    if (NOSPLIT.has(key) && r.unsplit_s > 0 && !(r.sql_s + r.python_s)) return null;    // job: no SQL/Python split
    if (key === "queries_per_call" && r.unsplit_s > 0 && !r.queries) return null;
    if (key === "pct_of_total_time" && by === "operation") return denom ? 100 * r.total_s / denom : 0;
    return r[key] ?? null;
}
function sidesOf(p, key, by, dn) {
    let a = rowVal(p.a, key, by, dn.a), b = rowVal(p.b, key, by, dn.b);
    if (SUM_KEYS.has(key)) { if (!p.a && !p.ua) a = 0; if (!p.b && !p.ub) b = 0; }
    return [a, b];
}

function dRowHtml(p, by, cols, dn) {
    const name0 = groupName(p.r, by), isOp = by === "operation";
    return `<tr data-name="${esc(name0)}"${isPicked(by, name0) ? ` class="picked"` : ""}>` + cols.map(c => {
        if (c.cls === "op") {
            const hint = isOp ? opHint(name0) : "", mark = ffBadge(by, name0) + newGone(p);
            return isOp ? `<td class="op" data-tip="${esc("<b>" + esc(name0) + "</b>" + (hint ? "<br>" + hint : "") +
                    `<span class="scale">Click for its change from A to B · right-click to select it.</span>`)}">${esc(name0)}${mark}</td>`
                : `<td class="op" title="${esc(name0)}">${esc(name0)}${mark}</td>`;
        }
        if (c.cls === "l") return `<td class="l dim" title="${esc(p.r[c.key] || "")}">${c.key === by ? "" : esc(p.r[c.key] || "")}</td>`;
        if (c.badge) {
            const a = p.a && p.a[c.key], b = p.b && p.b[c.key], bd = v => `<span class="badge b-${esc(v)}">${esc(v)}</span>`;
            return `<td>${a && b && a !== b ? bd(a) + " → " + bd(b) : bd(b || a)}</td>`;
        }
        const [a, b] = sidesOf(p, c.key, by, dn);
        if (a == null && b == null) return `<td class="na">–</td>`;
        return dCell(a, b, c.f, {pct: PCT_KEYS.has(c.key), color: c.tone ? TONE[c.key] : c.color ? heat(b ?? a, SCALES[c.key]) : null});
    }).join("") + "</tr>";
}

// {calls, total_s, sql_s, python_s, queries, errors, fails, max_s} -> every column a totals row shows; denom: the total
// time its "% tot" is a share of. An average of nothing (no calls, no queries) is none, not 0
function totVals(t, denom) {
    const div = (a, b) => b ? a / b : null;
    return {total_s: t.total_s, sql_s: t.sql_s, python_s: t.python_s, calls: t.calls, max_s: t.max_s, http_5xx: t.errors,
        fails: t.fails, fail_pct: t.calls ? 100 * t.fails / t.calls : null,
        pct_of_total_time: 100 * (div(t.total_s, denom) ?? 0), pct_sql_within_op: t.calls ? 100 * (div(t.sql_s, t.total_s) ?? 0) : null,
        pct_python_within_op: t.calls ? 100 * (div(t.python_s, t.total_s) ?? 0) : null, avg_ms: t.calls ? 1000 * div(t.total_s, t.calls) : null,
        queries_per_call: div(t.queries, t.calls), ms_sql_per_query: t.queries ? 1000 * div(t.sql_s, t.queries) : null};
}
const ZERO_T = {calls: 0, total_s: 0, sql_s: 0, python_s: 0, queries: 0, errors: 0, fails: 0, max_s: 0};

function dTotRow(label, ta, tb, da, db, cls) {
    const A = totVals(ta, da), B = totVals(tb, db);
    return `<tr${cls ? ` class="${cls}"` : ""}>` + visCols().map(c => {
        if (c.cls === "op") return `<td class="op lbl">${label}</td>`;
        if (!(c.key in A) || (c.key === "pct_of_total_time" && !cls)) return `<td class="na">–</td>`;   // the total: 100% of itself
        if (A[c.key] == null && B[c.key] == null) return `<td class="na">–</td>`;
        return dCell(A[c.key], B[c.key], c.f, {pct: PCT_KEYS.has(c.key), color: c.tone ? TONE[c.key] : null});
    }).join("") + "</tr>";
}

// the footer: A's totals, B's, and the change; the same three for the selected items (histogram search tags)
function dTotalsRows() {
    const ta = state.data.view.totals, tb = state.cmpData.view.totals;
    const three = (what, a, b, cls) => absRow(`${what} · <span class="cmpa">A</span>`, a, cls, ta.total_s) +
        absRow(`${what} · <span class="cmpb">B</span>`, b, cls, tb.total_s) + dTotRow(`${what} · change`, a, b, ta.total_s, tb.total_s, cls);
    const sa = onSide("A", selectionTotal), sb = onSide("B", selectionTotal);
    return three("Total", ta, tb) + (sa || sb ? three(esc(tagsLabel()), sa || ZERO_T, sb || ZERO_T, "sel") : "");
}

function renderDeltaTable(T, bodyOnly) {
    const by = state.tableGroup, {key, dir} = state.dsort, q = state.filter.trim().toLowerCase();
    const c = tablePairs(by), dn = {a: state.data.view.totals.total_s, b: state.cmpData.view.totals.total_s};
    const str = STR_KEYS.has(key), ck = key + dir + state.cmpMeasure;
    const sorted = c.sorted[ck] || (c.sorted[ck] = dSort(c.pairs, str ? p => key === "operation" ? groupName(p.r, by) : p.r[key]
        : p => dVal(...sidesOf(p, key, by, dn), PCT_KEYS.has(key)), dir, str));
    const rows = q ? sorted.filter(p => (p._s || (p._s = (p.r.family + " " + p.r.app + " " + p.r.operation).toLowerCase())).includes(q)) : sorted;
    const cols = visCols();
    Object.assign(T, {rows, shown: Math.min(TABLE_CHUNK, rows.length), by, denom: undefined, total: c.pairs.length,
        rowFn: p => dRowHtml(p, by, cols, dn)});
    setTableCount(T);
    const body = rows.slice(0, T.shown).map(T.rowFn).join("") ||
        `<tr><td class="empty" colspan="${cols.length}">No matching ${GROUP_UNIT[by]}</td></tr>`;
    const tb = $(T.tbl + " tbody");
    if (bodyOnly && tb) {
        tb.innerHTML = body;
        $(T.wrap).scrollTop = 0;
        return;
    }
    const head = cols.map(col => `<th class="${col.cls || ""}${thSorted(col.key, state.dsort)}" data-sort="${col.key}" data-tip="${esc(colTip(col) + DSORT_TIP)}">` +
        `${col.cls === "op" ? GROUP_LABEL[by] : col.label}</th>`).join("");
    $(T.tbl).innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody><tfoot>${dTotalsRows()}</tfoot>`;
}

/* ---- slow queries ----------------------------------------------------------------------------- */
let sqPairs = {a: null, b: null, pairs: [], sorted: {}};
function renderDeltaSqTable(T, bodyOnly) {
    const A = onSide("A", sqData), B = onSide("B", sqData), {key, dir} = state.dsortSq, q = state.sqFilter.trim().toLowerCase();
    if (sqPairs.a !== A.rows || sqPairs.b !== B.rows)                  // each side sends its shapes with the most time only
        sqPairs = {a: A.rows, b: B.rows, sorted: {}, pairs: pairRows(A.rows, B.rows, r => r.shape, A.shapes > A.rows.length, B.shapes > B.rows.length)};
    const sum = new Set(["n", "total_s"]), str = STR_KEYS.has(key), ck = key + dir + state.cmpMeasure;
    const vals = (p, k) => [p.a ? p.a[k] : sum.has(k) && !p.ua ? 0 : null, p.b ? p.b[k] : sum.has(k) && !p.ub ? 0 : null];
    const sorted = sqPairs.sorted[ck] || (sqPairs.sorted[ck] = dSort(sqPairs.pairs,
        str ? p => key === "db" ? sqDbs(p.r) : p.r[key] : p => dVal(...vals(p, key)), dir, str));
    const rows = sorted.filter(p => sqKeep(p.r) &&                   // the tables picked on the total's page, then the search
        (!q || (p._s || (p._s = (p.r.dbs.join(" ") + " " + p.r.head).toLowerCase())).includes(q)));
    const rowFn = p => {
        const r = p.r, cell = (k, fmt, color) => dCell(...vals(p, k), fmt, {color});
        return `<tr data-sq="${esc(r.id)}"${isSqPicked(r.shape) ? ` class="picked"` : ""}><td class="l dim">${fEpoch(r.last)}</td>` +
            `<td class="l dim" title="${esc(r.dbs.map(d => d || "–").join(", "))}">${esc(sqDbs(r))}</td>` +
            cell("n", nf0f, TONE.calls) + cell("total_s", fSec) + cell("avg_s", fSec, TONE.avg_ms) + cell("max_s", fSec) +
            `<td class="op sqhead" data-tip="${esc("<b>" + esc(r.head) + "</b><span class=\"scale\">Click for its longest run · right-click to select it.</span>")}">${esc(r.head)}${newGone(p)}</td></tr>`;
    };
    Object.assign(T, {rows, shown: Math.min(TABLE_CHUNK, rows.length), by: "slowq", denom: undefined, total: sqPairs.pairs.length, rowFn});
    setTableCount(T);
    const body = rows.slice(0, T.shown).map(rowFn).join("") ||
        `<tr><td class="empty" colspan="${SQ_COLS.length}">${sqPairs.pairs.length ? "No matching slow queries" : "No slow queries in A or B"}</td></tr>`;
    const tb = $(T.tbl + " tbody");
    if (bodyOnly && tb) {
        tb.innerHTML = body;
        $(T.wrap).scrollTop = 0;
        return;
    }
    const head = SQ_COLS.map(c => `<th class="${c.l ? "l" : ""}${thSorted(c.key, state.dsortSq)}" data-sqsort="${c.key}" data-tip="${esc((c.tip || "") + DSORT_TIP)}">${c.label}</th>`).join("");
    $(T.tbl).innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;
}

/* ---- selected items --------------------------------------------------------------------------- */
function renderDeltaSelTable(items) {
    const ta = state.data.view.totals.total_s, tb = state.cmpData.view.totals.total_s, dash = `<td class="na">–</td>`;
    const rows = items.map(it => {
        const a = onSide("A", () => selItemRow(it)), b = onSide("B", () => selItemRow(it)), issue = it.kind === "issue";
        const name = selNameCell(it), attrs = `data-sel-item="${it.id}"`;
        if (!a && !b) return `<tr ${attrs}>${name}<td class="empty-cell" colspan="10">in neither A nor B</td></tr>`;
        const v = (r, k, sum) => r ? r[k] ?? null : sum ? 0 : null;
        const cell = (k, fmt, color, sum) => dCell(v(a, k, sum), v(b, k, sum), fmt, {color});
        if (issue) return `<tr ${attrs}>${name}${cell("n", nf0f, TONE.calls, true)}${dash.repeat(9)}</tr>`;
        if ((a || b).sq) return `<tr ${attrs}>${name}${cell("calls", nf0f, TONE.calls, true)}${dash}${cell("total_s", fSec, null, true)}${dash}` +
            `${cell("avg_ms", nf0f, TONE.avg_ms)}${dash.repeat(3)}${cell("max_s", fSec)}${dash}</tr>`;
        const pa = a ? 100 * a.total_s / (ta || 1) : 0, pb = b ? 100 * b.total_s / (tb || 1) : 0;
        return `<tr ${attrs}>${name}${cell("calls", nf0f, TONE.calls, true)}${cell("fails", nf0f, null, true)}${cell("total_s", fSec, null, true)}` +
            dCell(pa, pb, fPct, {pct: true, color: heat(pb || pa, SCALES.pct_of_total_time)}) +
            `${cell("avg_ms", nf0f, TONE.avg_ms)}${cell("sql_s", fSec, null, true)}${cell("python_s", fSec, null, true)}` +
            `${cell("p95_s", fSec)}${cell("max_s", fSec)}${cell("queries_per_call", nf1f)}</tr>`;
    }).join("");
    $("#selTbl").innerHTML = `<thead><tr><th class="op l">item · change A → B</th><th>calls</th><th>fails</th><th>total s</th><th>% tot</th><th>avg ms</th><th>sql s</th><th>py s</th>` +
        `<th>p95 s</th><th>max s</th><th>qry/call</th></tr></thead><tbody>${rows}</tbody>`;
}

/* ---- statistics ------------------------------------------------------------------------------- */
function renderDeltaStats() {
    const A = state.data.view, B = state.cmpData.view, a = A.stats, b = B.stats;
    const ab = (x, y, f) => `A ${x == null ? "–" : f(x)} · B ${y == null ? "–" : f(y)}`;
    const both = (k, x, y, f, tip, cls, extra) => stat(k, dTxt(x, y, f), ab(x, y, f), tip, cls, extra);
    const avg = s => s.requests ? 1000 * s.request_s / s.requests : null;
    const sqlp = s => s.sql_s + s.python_s ? 100 * s.sql_s / (s.sql_s + s.python_s) : 0;
    const qa = onSide("A", sqData), qb = onSide("B", sqData), w = s => s.window || [];
    const ms = v => nf0.format(v) + " ms", pct = v => nf0.format(v) + "%";
    $("#stats").innerHTML =
        stat("Intervals", `<span class="cmpa">A</span> ${fDur(a.duration_s)} · <span class="cmpb">B</span> ${fDur(b.duration_s)}`,
            `A ${fStamp(w(a)[0])} → ${fStamp(w(a)[1])} · B ${fStamp(w(b)[0])} → ${fStamp(w(b)[1])}`,
            "Comparing B with A: each number below is the change from A to B, both counted in their own interval (totals are not scaled to the intervals' lengths).", "wide") +
        both("Requests", a.requests, b.requests, nf0f, "Requests in each interval.") +
        both("Request time", a.request_s, b.request_s, fDur, "Sum of SQL + Python time of every HTTP request, in each interval.", "filtercard",
            SNAP || !(a.requests || b.requests) ? "" : `<button class="btn ghost" id="reqHistOpen">Histogram</button>`) +
        both("Average request", avg(a), avg(b), ms, "Request time ÷ requests, in each interval.") +
        (a.jobs || b.jobs ? both("Background jobs", a.jobs_s, b.jobs_s, fDur, `Runs: A ${nf0.format(a.jobs)} · B ${nf0.format(b.jobs)}.`) : "") +
        stat("SQL share", dTxt(sqlp(a), sqlp(b), null, true), ab(sqlp(a), sqlp(b), pct), "Time inside PostgreSQL, as a share of SQL + Python time.") +
        both("SQL queries", a.queries, b.queries, nf0f, `Per request: A ${a.requests ? nf1.format(a.queries / a.requests) : "–"} · B ${b.requests ? nf1.format(b.queries / b.requests) : "–"}.`) +
        (qa.n || qb.n ? both("Slow queries", qa.n, qb.n, nf0f, "Runs of the slow-query logs logged in each interval.", "filtercard",
            `<button class="btn ghost" id="sqOpen">List</button>`) : "") +
        dErrorsCard(a, b, A.levels, B.levels) +
        both("Operations", a.operations, b.operations, nf0f, "Distinct operations in each interval.") +
        dStatusCard(a.status || [], b.status || []) + filterCard() + eventsCard() + ipCard();
    loadIps();
}

function dErrorsCard(a, b, la, lb) {
    const row = (cls, tag, x, y, what) => `<span class="code ${cls}" data-tip="${esc(`${what}: ${dTip(x, y, nf0f)}`)}"><i>${tag}</i>` +
        `<span class="n">${dTxt(x, y, nf0f)}</span></span>`;
    return `<div class="stat"><span class="k">Errors &amp; warnings · change</span><div class="codes">` +
        row("c5", "FAIL", a.fails, b.fails, "Failed requests and jobs (HTTP 5xx, 4xx but 404, an ERROR logged while it ran, a failed or killed run)") +
        row("c5", "5xx", a.errors_5xx, b.errors_5xx, "HTTP 5xx responses") + row("c5", "ERROR", la.errors, lb.errors, "Log entries at level ERROR or CRITICAL") +
        row("c4", "WARN", la.warnings, lb.warnings, "Log entries at level WARNING") + `</div></div>`;
}

function dStatusCard(sa, sb) {
    const m = new Map();
    for (const [code, n] of sa) m.set(code, [n, 0]);
    for (const [code, n] of sb) m.set(code, [(m.get(code) || [0])[0], n]);
    const items = [...m].sort((x, y) => x[0].localeCompare(y[0])).map(([code, [x, y]]) =>
        `<span class="code c${"2345".includes(code[0]) ? code[0] : "x"}" data-tip="${esc(dTip(x, y, nf0f))}"><i>${esc(code)}</i><span class="n">${dTxt(x, y, nf0f)}</span></span>`).join("");
    return `<div class="stat wide" data-tip="Change in the number of requests per HTTP status code."><span class="k">HTTP status · change</span>` +
        `<div class="codes">${items || `<span class="s">none</span>`}</div></div>`;
}

/* ---- errors and warnings ---------------------------------------------------------------------- */
let dIssueRows = [];                 // the rows shown, in order: data-i indexes them
const issueKey = r => r.level + "\x1f" + r.logger + "\x1f" + r.message;

function renderDeltaIssues() {
    const A = state.data.view, B = state.cmpData.view, q = state.issueFilter.trim().toLowerCase(), lv = state.issueLevel;
    // only the most frequent messages travel: one missing from a side that lists them all is not in it at all
    const cut = v => v.issues.filter(r => !r.pinned).length < v.issues_distinct;
    const n = (p, s) => p[s] ? p[s].n : p["u" + s] ? null : 0;
    const ta = A.levels.errors + A.levels.warnings, tb = B.levels.errors + B.levels.warnings;
    const pairs = pairRows(A.issues, B.issues, issueKey, cut(A), cut(B)).filter(({r}) =>
        (lv === "all" || (lv === "errors" ? r.level !== "WARNING" : r.level === "WARNING")) &&
        (!q || (r.message + " " + r.logger + " " + r.exc + " " + r.src).toLowerCase().includes(q)));
    dIssueRows = dSort(pairs, p => dVal(n(p, "a"), n(p, "b")), state.dsortIssues, false);
    $("#issueCount").innerHTML = `errors ${dTxt(A.levels.errors, B.levels.errors, nf0f)} · warnings ${dTxt(A.levels.warnings, B.levels.warnings, nf0f)} · A → B`;
    const short = l => l.split(".").slice(-2).join(".");
    const head = `<thead><tr><th>level</th><th class="sorted${state.dsortIssues > 0 ? " asc" : ""}" data-dsort-issues="1" data-tip="${esc("The change in how many times it was logged." + DSORT_TIP)}">count</th>` +
        `<th>share</th><th class="l">message</th><th class="l">logger</th><th class="l">exception</th><th class="l">source</th><th class="l">during</th><th>first seen</th><th>last seen</th></tr></thead>`;
    const body = dIssueRows.map((p, i) => {
        const r = p.r, x = n(p, "a"), y = n(p, "b");
        const count = x == null || y == null ? `<td data-tip="${esc(`Not among the ${(x == null ? A : B).issues.length} most frequent messages of ${x == null ? "A" : "B"}.`)}">?</td>`
            : dCell(x, y, nf0f, {color: TONE.calls});
        const share = x == null || y == null ? `<td class="na">–</td>` : dCell(ta ? 100 * x / ta : 0, tb ? 100 * y / tb : 0, fPct, {pct: true});
        return `<tr data-i="${i}"${isIssuePicked(r) ? ` class="picked"` : ""}>` +
            `<td><span class="badge ${r.level === "WARNING" ? "b-mixed" : "b-slow-queries"}">${esc(r.level)}</span></td>${count}${share}` +
            `<td class="l msg" data-tip="${esc(esc(r.sample) + '<span class="scale">Click for its change from A to B · right-click to add/remove it as a histogram item.</span>')}">${esc(r.message)}${ffBadge("issue", issueKeyOf(r))}${newGone(p)}</td>` +
            `<td class="l" title="${esc(r.logger)}">${esc(short(r.logger))}</td><td class="l">${esc(r.exc || "")}</td><td class="l">${esc(r.src || "")}</td>${duringCell(r)}` +
            `<td>${esc(fStamp(r.first))}</td><td>${esc(fStamp(r.last))}</td></tr>`;
    }).join("") || `<tr><td class="empty" colspan="10">${A.issues.length || B.issues.length ? "No matching messages" : "No warnings or errors in A or B"}</td></tr>`;
    $("#issuesTbl").innerHTML = head + `<tbody>${body}</tbody>`;
}
