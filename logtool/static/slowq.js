"use strict";

/* Slow queries (PostgreSQL slow-query logs): their table, SQL laid out and highlighted, the form of one.
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

/* ---- slow queries (PostgreSQL slow-query logs): one table row per query, a form with its SQL ---------------- */
// one row per shape: the runs of one query whatever its values (its SQL with every literal replaced by ?)
const SQ_COLS = [
    {key: "last", label: "last logged", l: true, tip: "When PostgreSQL logged its last run (UTC), as that run ended."},
    {key: "db", label: "database", l: true},
    {key: "n", label: "runs", tip: "Runs of this query in the selection, whatever its values."},
    {key: "total_s", label: "total s", tip: "How long its runs ran, added up."},
    {key: "avg_s", label: "avg s"},
    {key: "max_s", label: "max s", tip: "Its longest run: clicking the row opens it."},
    {key: "head", label: "SQL (shape)", l: true, tip: "Its SQL with every literal replaced by ? and lists of values folded into one."},
];
const sqData = () => ((showing() === "B" ? state.cmpData : state.data) || {}).slowq || {rows: [], n: 0, labels: {}};
const fEpoch = s => new Date(s * 1000).toISOString().replace("T", " ").slice(0, 23);

const sqDbs = r => r.dbs.length === 1 ? r.dbs[0] || "–" : `${r.dbs.length} databases`;
function sqRowHtml(r) {
    return `<tr data-sq="${esc(r.id)}"${isSqPicked(r.shape) ? ` class="picked"` : ""}><td class="l dim">${fEpoch(r.last)}</td>` +
        `<td class="l dim" title="${esc(r.dbs.map(d => d || "–").join(", "))}">${esc(sqDbs(r))}</td>` +
        `<td style="color:${TONE.calls}">${nf0.format(r.n)}</td><td>${fSec(r.total_s)}</td><td style="color:${TONE.avg_ms}">${fSec(r.avg_s)}</td><td>${fSec(r.max_s)}</td>` +
        `<td class="op sqhead" data-tip="${esc("<b>" + esc(r.head) + "</b><span class=\"scale\">Click for its longest run · right-click to select it (its runs become a histogram item).</span>")}">${esc(r.head)}</td></tr>`;
}

function renderSqTable(T, bodyOnly) {
    if (deltaOn()) return renderDeltaSqTable(T, bodyOnly);
    const d = sqData(), {key, dir} = state.sqSort, q = state.sqFilter.trim().toLowerCase();
    const cache = d._sorted || (d._sorted = {});
    let rows = cache[key + dir] || (cache[key + dir] = d.rows.slice().sort((a, b) => {
        const x = key === "db" ? sqDbs(a) : a[key], y = key === "db" ? sqDbs(b) : b[key];
        return (typeof x === "number" ? x - y : String(x || "").localeCompare(String(y || ""))) * dir;
    }));
    if (q) rows = rows.filter(r => (r._s || (r._s = (r.dbs.join(" ") + " " + r.head).toLowerCase())).includes(q));
    if (state.sqTables.length) rows = rows.filter(sqKeep);
    Object.assign(T, {rows, shown: Math.min(TABLE_CHUNK, rows.length), by: "slowq", denom: undefined, total: d.shapes || 0, rowFn: sqRowHtml});
    setTableCount(T);
    const t = sqTotals(d), dbs = new Set(d.rows.filter(sqKeep).flatMap(r => r.dbs)).size;
    const total = `<tr class="evtotal link${isSqPicked(SQ_ALL) ? " picked" : ""}" data-sq-total="1"><td class="l"></td><td class="l dim">${dbs ? plural(dbs, "database") : ""}</td>` +   // always first
        `<td style="color:${TONE.calls}">${nf0.format(t.n)}</td><td>${fSec(t.total_s)}</td><td style="color:${TONE.avg_ms}">${fSec(t.n ? t.total_s / t.n : 0)}</td>` +
        `<td>${fSec(t.max_s)}</td><td class="op"><b>slow queries total</b> <span class="sub">· ${plural(t.shapes, "distinct query", "distinct queries")}` +
        (state.sqTables.length ? ` of ${plural(state.sqTables.length, "table")}` : "") +
        ` · click for them by table · right-click to plot them all</span></td></tr>`;
    const body = total + (rows.slice(0, T.shown).map(sqRowHtml).join("") ||
        `<tr><td class="empty" colspan="${SQ_COLS.length}">${d.n ? "No matching slow queries" : "No slow queries in the selection"}</td></tr>`);
    const tb = $(T.tbl + " tbody");
    if (bodyOnly && tb) {
        tb.innerHTML = body;
        $(T.wrap).scrollTop = 0;
        return;
    }
    const head = SQ_COLS.map(c => `<th class="${c.l ? "l" : ""}${c.key === key ? " sorted" + (dir > 0 ? " asc" : "") : ""}" data-sqsort="${c.key}"` +
        `${c.tip ? ` data-tip="${esc(c.tip)}"` : ""}>${c.label}</th>`).join("");
    $(T.tbl).innerHTML = `<thead><tr>${head}</tr></thead><tbody>${body}</tbody>`;
}

// SQL laid out for reading (a logged query is often one long line) and highlighted. layout: false keeps it as logged
const SQL_TOKEN = /(--[^\n]*|\/\*[\s\S]*?\*\/)|([Ee]?'(?:[^']|'')*'?)|("(?:[^"]|"")*"?)|(\$\d+|%\(\w+\)s|%s)|((?<![\w$.])\d+(?:\.\d+)?(?![\w.]))|([A-Za-z_][\w$]*)|(\s+)|([\s\S])/g;
const SQL_KW = new Set(("select from where and or not in is null as on join left right inner outer full cross lateral natural group by " +
    "order having limit offset fetch union intersect except all distinct insert into values update set delete returning with recursive " +
    "case when then else end exists between like ilike similar asc desc nulls first last for share no key nowait skip locked conflict do " +
    "nothing using over partition window filter true false any some cast interval array default").split(" "));
const SQL_BREAK = new Set(["select", "from", "where", "group", "order", "having", "limit", "offset", "union", "intersect", "except",
    "returning", "values", "set", "with", "join", "left", "right", "inner", "full", "cross", "natural", "on", "and", "or", "insert",
    "update", "delete", "for", "window"]);
const SQL_DEEPER = new Set(["and", "or", "on"]);                // continuation lines: indented under their clause
const SQL_GLUE = new Set(["left", "right", "inner", "outer", "full", "cross", "natural", "for", "do", "on", "union", "intersect",
    "except", "distinct", "is", "not"]);                         // no new line after these (LEFT JOIN, ON CONFLICT, FOR UPDATE...)
const SQL_CLS = ["sql-cm", "sql-str", "sql-qid", "sql-param", "sql-num"];   // the first five groups of SQL_TOKEN

function sqlHtml(sql, layout) {
    let out = "", depth = 0, space = false, prev = "", between = false;
    for (const m of sql.matchAll(SQL_TOKEN)) {
        const tok = m[0], g = m.slice(1).findIndex(x => x !== undefined), word = g === 5 ? tok.toLowerCase() : "";
        if (g === 6 && layout) { space = true; continue; }          // whitespace: one space, or the new line below
        if (layout) {
            const brk = out && SQL_BREAK.has(word) && !SQL_GLUE.has(prev) && !(word === "and" && between);   // x BETWEEN a AND b
            if (brk) out += "\n" + "  ".repeat(depth * 2 + (SQL_DEEPER.has(word) ? 1 : 0));
            else if (space) out += " ";
            space = false;
            if (tok === "(") depth++;
            else if (tok === ")") depth = Math.max(0, depth - 1);
        }
        if (word === "between") between = true;
        else if (word === "and") between = false;
        if (g !== 6) prev = word;
        out += g >= 0 && g < 5 ? `<span class="${SQL_CLS[g]}">${esc(tok)}</span>` : SQL_KW.has(word) ? `<span class="sql-kw">${esc(tok)}</span>` : esc(tok);
    }
    return out;
}

function renderSqlPane() {
    const d = form && form.kind === "slowq" && form.d;
    if (!d || !$("#sqlPane")) return;
    const lay = form.layout !== false;
    $("#sqlPane").innerHTML = `<div class="exhead"><span class="seg">` +
        `<button class="btn ghost${lay ? " on" : ""}" data-sql-mode="1">Formatted</button><button class="btn ghost${lay ? "" : " on"}" data-sql-mode="0">As logged</button></span>` +
        `<button class="btn ghost" data-copy="${esc(d.sql)}">Copy</button></div>` +
        (d.cut ? `<div class="sub">The query was longer than 100,000 characters: the rest is cut.</div>` : "") +
        `<pre class="full sql">${sqlHtml(d.sql, lay)}</pre>`;
}

// every run of one shape in the selection ([[logged at s, seconds]]): comparing, A's, else B's
const sqShapeRuns = shape => {
    const runs = side => side.rows.filter(r => r.shape === shape).flatMap(r => r.runs);
    return runs(sqData()).length || !comparing() ? runs(sqData()) : runs(onSide("B", sqData));
};

function sameShapeSection(d) {
    const s = d.same;
    if (!s.n) return `<div class="sub">No run of this query is left in the selection.</div>`;
    const f = (k, val) => `<div class="fact"><span class="k">${k}</span><span class="val">${val}</span></div>`;
    const rows = s.items.map(x => `<tr class="link${x.id === d.id ? " picked" : ""}" data-sq-open="${esc(x.id)}"><td class="l">${fEpoch(x.t)}</td>` +
        `<td class="l dim">${esc(x.db || "–")}</td><td style="color:${TONE.avg_ms}">${fSec(x.s)}</td></tr>`).join("");
    return `<div class="pane-card"><div class="facts">` + f("Runs", `<span style="color:${TONE.calls}">${nf0.format(s.n)}</span>`) + f("Total time", fDur(s.total_s)) +
        f("Average · max", `${fSec(s.total_s / s.n)} s · ${fSec(s.max_s)} s`) + f("First · last", `${fEpoch(s.first)} · ${fEpoch(s.last)}`) + `</div>` +
        `<div class="msg-block"><span class="k">Shape <span class="sub">its SQL with every literal replaced by ?, lists folded</span></span>` +
        `<pre class="full sql">${sqlHtml(d.shape_text, true)}</pre></div></div>` +
        `<div class="pane-card">${freqHist(sqShapeRuns(d.shape).map(([t]) => [Math.floor(t / 60), 1, 0, 0, 0, 0]).sort((a, b) => a[0] - b[0]), 1, "runs")}</div>` +
        `<div class="pane-card">${durHist(s.durations, [["this one", 1000 * d.s, "#ef8a5a"]], "runs")}</div>` +
        `<div class="pane-card"><div class="sub">${s.n > s.items.length ? `The ${nf0.format(s.items.length)} longest runs, in time order` : "Every run, in time order"}; click one to open it.</div>` +
        `<div class="table-wrap occwrap"><table class="static occtbl"><thead><tr><th class="l">logged at</th><th class="l">database</th><th>duration s</th></tr></thead><tbody>${rows}</tbody></table></div></div>`;
}

function runningSection(r) {
    if (!r.n) return `<div class="sub">No request or job of its database overlaps it in the loaded logs.</div>`;
    const rows = r.items.map(o => `<tr class="link" data-run-op="${esc(o.operation)}"><td class="l">${fStamp(o.stamp)}</td>` +
        `<td class="l op">${esc(o.operation)}</td><td class="l dim">${esc(o.family)}</td><td style="color:${TONE.avg_ms}">${fSec(o.seconds)}</td></tr>`).join("");
    return `<div class="sub srcnote">The requests and jobs whose run overlaps the query's, to the second, in its database${r.n > r.items.length ? ` (the ${nf0.format(r.items.length)} longest of ${nf0.format(r.n)})` : ""}. ` +
        `Matched by time only: the slow-query log names no worker. Click one to open its operation.</div>` +
        `<div class="table-wrap occwrap"><table class="static occtbl"><thead><tr><th class="l">ended at</th><th class="l">operation</th><th class="l">type</th><th>seconds</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

// the slow queries that overlapped an operation / app / type's calls (its "Logged during" tab)
function sqDuringSection(sd, grouped) {
    const head = `<div class="pane-head"><b>Slow queries during it</b></div>`;
    if (!sd.n) return head + `<div class="sub">No slow query of the slow-query logs overlaps ${grouped ? "its operations' calls" : "its calls"}.</div>`;
    const rows = sd.items.map(x => `<tr class="link" data-sq-open="${esc(x.id)}"><td class="l">${fEpoch(x.last)}</td>` +
        `<td class="l dim" title="${esc(x.dbs.map(d => d || "–").join(", "))}">${esc(sqDbs(x))}</td><td style="color:${TONE.calls}">${nf0.format(x.n)}</td>` +
        `<td>${fSec(x.total_s)}</td><td>${fSec(x.max_s)}</td><td>${nf0.format(x.calls)}</td><td class="l op sqhead" title="${esc(x.head)}">${esc(x.head)}</td></tr>`).join("");
    return head + `<div class="sub srcnote">${plural(sd.runs, "run")} of ${plural(sd.n, "distinct slow query", "distinct slow queries")} ran while ` +
        `${grouped ? "its operations" : "it"} did: their spans overlap, to the second, in the same database` +
        `${sd.n > sd.items.length ? ` (the ${nf0.format(sd.items.length)} with the most time shown)` : ""}. One row per query whatever its values. ` +
        `Matched by time only: the slow-query log names no worker, so a query may belong to another request that ran meanwhile. Click one to open its longest run.</div>` +
        `<div class="table-wrap occwrap"><table class="static occtbl"><thead><tr><th class="l">last logged</th><th class="l">database</th>` +
        `<th data-tip="Its runs that overlap these calls.">runs</th><th>total s</th><th>max s</th>` +
        `<th data-tip="How many of the calls its runs overlap, added up.">calls</th><th class="l">SQL (shape)</th></tr></thead><tbody>${rows}</tbody></table></div>`;
}

function openSlowq(id) {
    if (!state.data) return false;
    pushForm();
    // showing the change: the run is A's or B's, and its form is read in that interval
    const inB = deltaOn() && !sqData().rows.some(x => x.id === id) && onSide("B", sqData).rows.some(x => x.id === id);
    const r = (inB ? onSide("B", sqData) : sqData()).rows.find(x => x.id === id);   // a shape's row, opened on its longest run
    form = {kind: "slowq", id, shape: r && r.shape, layout: form && form.kind === "slowq" ? form.layout : true};
    const seq = ++detailSeq;
    raw.seq++;
    const loading = `<div class="sub">Loading…</div>`;
    const head = d => `<div class="mhead"><span class="badge b-slow-queries">slow query</span>` +
        (d ? `<span><b>${fSec(d.s)} s</b></span><span class="sub">${esc(d.db || "no database")} · logged ${fEpoch(d.t)} UTC</span>` +
             (state.data.hist_key ? selButton().replace("Selected items are plotted", "Selecting a slow query plots the runs of its shape") : "") : "") + `</div>`;
    const tabs = [{id: "sql", label: "SQL", html: `<div class="pane-card" id="sqlPane">${loading}</div>`},
                  {id: "same", label: r ? `Same shape (${nf0.format(r.n)})` : "Same shape", html: `<div id="sameSection">${loading}</div>`}];
    const logs = !SNAP && state.files.some(f => f.kind === "log");
    if (logs) tabs.push({id: "running", label: "Running at the same time", html: `<div class="pane-card" id="runSection">${loading}</div>`});
    showForm("Slow query" + (inB ? " · in B" : deltaOn() ? " · in A" : ""), head(null), tabs, "slowq");
    const p = selectionParams(inB ? state.cmp : undefined);
    p.set("id", id);
    api("/api/slowq?" + p).then(d => {
        if (seq !== detailSeq) return;
        form.d = d;
        form.shape = d.shape;
        const f = (k, val) => `<div class="fact"><span class="k">${k}</span><span class="val">${val}</span></div>`;
        $("#mSheet").innerHTML = head(d) + `<div class="facts">` + f("Started", `≈ ${fEpoch(d.t - d.s)}`) + f("Logged (ended)", fEpoch(d.t)) +
            f("Duration", `<span style="color:${TONE.avg_ms}">${fSec(d.s)} s</span>`) + f("Database", esc(d.db || "–")) +
            f("Same shape", `${nf0.format(d.same.n)} run${d.same.n === 1 ? "" : "s"} in the selection`) +
            f("Tables", (d.tables || []).map(([t, m]) => `${esc(t)} <span class="sub">${m}</span>`).join(", ") || "none found") + `</div>`;
        renderSqlPane();
        $("#sameSection").innerHTML = sameShapeSection(d);
        setTabLabel("same", `Same shape (${nf0.format(d.same.n)})`);
    }).catch(e => {
        if (seq !== detailSeq) return;
        for (const id_ of ["#sqlPane", "#sameSection"]) $(id_).innerHTML = `<div class="sub err">Could not load the query: ${esc(e.message)}</div>`;
    });
    if (!logs) return true;
    p.set("running", "1");
    api("/api/slowq?" + p).then(rn => {
        if (seq !== detailSeq) return;
        $("#runSection").innerHTML = runningSection(rn);
        setTabLabel("running", `Running at the same time (${nf0.format(rn.n)})`);
    }).catch(e => { if (seq === detailSeq) $("#runSection").innerHTML = `<div class="sub err">${esc(e.message)}</div>`; });
    return true;
}

// ---- "slow queries total": the first row of the slow-query table; its form groups every run by the tables it reads
// or writes (a query naming several tables is in each of their groups) ----
const SQT_COLS = [["table", "table", "l"], ["access", "access", "l"], ["shapes", "queries"], ["n", "runs"], ["total_s", "total s"],
                  ["pct", "% of time"], ["avg_s", "avg s"], ["max_s", "max s"]];

// the slow queries the table filter keeps, added up (all of them without one)
function sqTotals(d) {
    if (!state.sqTables.length) return {n: d.n || 0, total_s: d.total_s || 0, max_s: d.max_s || 0, shapes: d.shapes || 0};
    const rows = d.rows.filter(sqKeep);
    return {n: rows.reduce((a, r) => a + r.n, 0), total_s: rows.reduce((a, r) => a + r.total_s, 0),
            max_s: Math.max(0, ...rows.map(r => r.max_s)), shapes: rows.length};
}

function setSqTables(list) {
    state.sqTables = list;
    if (state.data) renderSqPanel(true);
    if (!state.hidden.hist) renderHist();
    renderStats();                                                   // the filter card counts them
    if (form && form.kind === "sqtotal") renderSqTotal();
}

// the Slow queries form (General Info's Slow queries card, List): the slow queries' table
function openSqList() {
    if (!state.data) return false;
    pushForm();
    form = {kind: "sqlist"};
    raw.seq++;
    const tabs = [{id: "sqlist", label: "Slow queries", html: `<div class="pane-card">` +
        `<div class="panel-tools sqtools"><span class="count" id="sqCount"></span> <input type="search" id="sqFilter" placeholder="Filter (SQL or database)…" spellcheck="false" value="${esc(state.sqFilter)}"></div>` +
        `<div id="sqBody"><div class="table-wrap"><table id="sqTbl"></table></div></div><div class="sub" id="sqNone" hidden>No slow-query log in the selection.</div></div>`}];
    showForm("Slow queries" + (deltaOn() ? " · change from A to B" : ""), `<div class="mhead"><span class="badge b-slow-queries">slow queries</span>` +
        `<span class="sub">${state.interval ? "in the time interval" : "in the whole selection"}</span></div>`, tabs, "slowq");
    renderSqPanel();
    return true;
}

function openSqTotal() {
    if (!state.data) return false;
    const sort = form && form.kind === "sqtotal" ? form.sort : ["total_s", -1];
    pushForm();
    form = {kind: "sqtotal", sort, keys: []};
    raw.seq++;
    const d = sqData(), f = (k, val) => `<div class="fact"><span class="k">${k}</span><span class="val">${val}</span></div>`;
    const sheet = `<div class="mhead"><span class="badge b-slow-queries">slow queries</span><span><b>${nf0.format(d.n)}</b> runs</span>` +
        `<span class="sub">${state.interval ? "in the time interval" : "in the whole selection"}</span>` +
        (state.data.hist_key ? selButton().replace("Selected items are plotted", "Selecting it plots every slow query (those of the filtered tables)") : "") +
        `</div><div class="facts">` +
        f("Distinct queries", nf0.format(d.shapes || 0)) + f("Total time", fDur(d.total_s || 0)) +
        f("Average · max", `${fSec(d.n ? d.total_s / d.n : 0)} s · ${fSec(d.max_s || 0)} s`) +
        f("Tables", nf0.format((d.by_table || []).filter(t => t.table).length)) + `</div>`;
    showForm("Slow queries", sheet, [{id: "tables", label: `By table (${nf0.format((d.by_table || []).length)})`,
                                      html: `<div class="pane-card" id="sqtBody"></div>`}], "slowq");
    renderSqTotal();
    return true;
}

function renderSqTotal() {
    if (!$("#sqtBody")) return;
    const d = sqData(), [sk, dir] = form.sort, rows = (d.by_table || []).slice();
    rows.sort((a, b) => (typeof a[sk] === "number" ? dir * (a[sk] - b[sk]) : dir * String(a[sk]).localeCompare(String(b[sk]))) ||
        a.table.localeCompare(b.table));
    const th = ([k, label, cls]) => `<th class="${cls || ""} link" data-sqt-sort="${k}">${label}${sk === k ? (dir < 0 ? " ▼" : " ▲") : ""}</th>`;
    form.keys = rows.map(r => r.table);
    const keep = new Set(state.sqTables), t = sqTotals(d);
    $("#sqtBody").innerHTML = !rows.length ? `<div class="sub">No slow query in the selection.</div>` :
        (keep.size ? `<div class="sub">Filter: ${plural(t.n, "run")} of ${plural(t.shapes, "distinct query", "distinct queries")} kept, those of ` +
                     `${plural(keep.size, "table")} (the table, the total and the histogram's slow queries) <button class="btn ghost" id="sqtClear">Clear</button></div>` : "") +
        `<div class="sub srcnote">Every run grouped by the tables its SQL reads (FROM, JOIN, subqueries) or writes (UPDATE, INSERT INTO, ` +
        `DELETE FROM). A query naming several tables is in each of their groups, so the groups add up to more than the total. ` +
        `Click rows to keep only the slow queries of those tables (a filter); click a column to sort.</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr><th></th>${SQT_COLS.map(th).join("")}</tr></thead><tbody>` +
        rows.map((r, i) => `<tr class="link${keep.has(r.table) ? " picked" : ""}" data-sqt-i="${i}"><td>${keep.has(r.table) ? "✓" : ""}</td>` +
            `<td class="l">${r.table ? esc(r.table) : `<span class="sub">none found</span>`}</td><td class="l dim">${esc(r.access)}</td>` +
            `<td>${nf0.format(r.shapes)}</td><td style="color:${TONE.calls}">${nf0.format(r.n)}</td><td>${fSec(r.total_s)}</td><td>${fPct(r.pct)}</td>` +
            `<td style="color:${TONE.avg_ms}">${fSec(r.avg_s)}</td><td>${fSec(r.max_s)}</td></tr>`).join("") + `</tbody></table></div>`;
}

document.addEventListener("contextmenu", e => {                      // right-click the total: plot every slow query, or not
    if (!e.target.closest("#sqTbl tr[data-sq-total]") || !(state.data && state.data.hist_key)) return;
    e.preventDefault();
    const was = isSqPicked(SQ_ALL);
    toggleSqTag(SQ_ALL);
    showTip(`${was ? "Removed" : "Added"} every slow query ${was ? "from" : "to"} the histogram`, e.clientX, e.clientY);
    setTimeout(hideTip, 1400);
});

document.addEventListener("click", e => {
    if (e.target.closest("#sqtClear")) return setSqTables([]);
    const row = e.target.closest("[data-sqt-i]");
    if (row && form && form.kind === "sqtotal") {                    // a table: keep its slow queries, or not any more
        const k = form.keys[+row.dataset.sqtI];
        return setSqTables(state.sqTables.includes(k) ? state.sqTables.filter(x => x !== k) : state.sqTables.concat([k]));
    }
    if (e.target.closest("#sqTbl tr[data-sq-total]")) return openSqTotal();
    const s = e.target.closest("[data-sqt-sort]");
    if (s && form && form.kind === "sqtotal") {                      // sort by a column (again: the other way)
        const k = s.dataset.sqtSort;
        form.sort = [k, form.sort[0] === k ? -form.sort[1] : k === "table" || k === "access" ? 1 : -1];
        renderSqTotal();
    }
});
