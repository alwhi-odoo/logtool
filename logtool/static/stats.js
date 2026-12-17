"use strict";

/* renderAll() (every panel redrawn from state.data), the statistics cards (Filter by IP among them), the Request
 * time popup, the collapsed panels.
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

/* ---------------------------------------------------------------------- *
 * rendering: analysis
 * ---------------------------------------------------------------------- */
function renderAll() {
    renderLive();
    renderFiles();
    renderDbs();
    renderTime();
    renderSeriesBtn();
    renderFfButton();
    const has = !!state.data;
    for (const id of ["statsGroup", "tablePanel", "issuesPanel"]) $("#" + id).hidden = !has;
    $("#histPanel").hidden = !has || !state.data.hist_key;                       // no per-minute data in an older import
    $("#exportBtn").hidden = $("#exportHtmlBtn").hidden = !has || state.data.imported;   // re-exporting an import would just hand back what it already is
    $("#selPanel").hidden = !has || !pickedCount();
    hideTip();                                                                     // its element is about to be replaced
    if (!has) {                                                                    // nothing loaded (a full reset): no panel left
        return;
    }
    try {
        renderStats();
        if (!state.hidden.hist) renderHist();                                      // hidden panels are drawn when opened
        renderTable();
        if (!state.hidden.issues) renderIssues();
        renderEventsPanel();
        renderWorkers();
        applyCollapsed();
    } catch (e) {                                                                  // e.g. an imported summary missing a part
        console.error(e);
        setNotice("Some of this data could not be shown (" + e.message + "). An imported summary may be from another version or edited.", true);
    }
}

const view = () => showing() === "B" ? state.cmpData.view : state.data.view;      // B's while the selector shows B

function stat(k, v, s, tipText, cls, extra) {
    return `<div class="stat ${cls || ""}"${tipText ? ` data-tip="${esc(tipText)}"` : ""}>` +
        `<span class="k">${k}</span><span class="v">${v}</span><span class="s">${s || "&nbsp;"}</span>${extra || ""}</div>`;
}

// HTTP status: a colored code badge followed by its request count
function statusCard(status) {
    const items = status.map(([code, n]) =>
        `<span class="code c${"2345".includes(code[0]) ? code[0] : "x"}"><i>${esc(code)}</i><span class="n">${nf0.format(n)}</span></span>`).join("");
    return `<div class="stat wide" data-tip="Number of requests per HTTP status code."><span class="k">HTTP status · requests</span>` +
        `<div class="codes">${items || `<span class="s">none</span>`}</div></div>`;
}

// errors and warnings: failed calls, HTTP 5xx responses, ERROR / WARNING log entries
function errorsCard(s, lv, errPct) {
    const row = (cls, tag, n, what) =>
        `<span class="code ${cls}" data-tip="${esc(what)}"><i>${tag}</i><span class="n">${nf0.format(n)}</span></span>`;
    const causes = (s.fail_causes || []).map(([c, n]) => `${esc(c)}: ${nf0.format(n)}`).join("<br>");
    return `<div class="stat"><span class="k">Errors &amp; warnings</span><div class="codes">` +
        row("c5", "FAIL", s.fails || 0, `Failed requests and jobs: ${fPct(s.calls_all ? 100 * (s.fails || 0) / s.calls_all : 0)} of them. ` +
            `A failure is an HTTP 5xx, a 4xx other than 404, an ERROR logged while it ran, or a cron / automation run that ended failed or was killed.` +
            (causes ? `<br><br>${causes}<br>(a call can have several causes)` : "")) +
        row("c5", "5xx", s.errors_5xx, `HTTP 5xx responses: ${fPct(errPct)} of requests`) +
        row("c5", "ERROR", lv.errors, "Log entries at level ERROR or CRITICAL") +
        row("c4", "WARN", lv.warnings, "Log entries at level WARNING") + `</div></div>`;
}

function renderStats() {
    if (deltaOn()) return renderDeltaStats();
    const v = view(), s = v.stats, full = state.data.full_totals, iv = state.interval;
    const share = (a, b) => iv && b ? `${fPct(100 * a / b)} of selection` : "";
    const sqlPct = s.sql_s + s.python_s ? 100 * s.sql_s / (s.sql_s + s.python_s) : 0;
    const errPct = s.requests ? 100 * s.errors_5xx / s.requests : 0;
    $("#stats").innerHTML =
        stat(iv ? "Time interval" : "Time window", fDur(s.duration_s), `${fStamp((s.window || [])[0])} → ${fStamp((s.window || [])[1])}`, "First to last log timestamp of the analyzed lines.", "wide") +
        stat("Log entries", nf0.format(s.header_lines), `${nf0.format(s.lines)} lines · ${v.files.length} file${v.files.length > 1 ? "s" : ""}`,
            "A log entry starts with a timestamp. Tracebacks and other continuation lines belong to the entry above them, so lines ≥ entries.") +
        stat("Requests", nf0.format(s.requests),
            share(s.requests, full.req_calls) || ((s.req_per_s ? nf2.format(s.req_per_s) + " / s avg" : "") + (s.unparsable ? ` · ${nf0.format(s.unparsable)} unparsable` : "")) +
                (s.held_n ? ` · ${nf0.format(s.held_n)} held open` : ""),
            "Recognized log formats: " + ((s.formats || []).map(([k, n]) => `${esc(k)} (${nf0.format(n)})`).join("; ") || "none") +
                (s.held_n ? `. ${nf0.format(s.held_n)} WebSocket / long-poll connections were held open for ${fDur(s.held_s)} in total; that is waiting, so it is not counted as processing time.` : "")) +
        stat("Request time", fDur(s.request_s), share(s.request_s, full.req_total_s) || `${nf0.format(s.request_s)} s across all workers`,
            "Sum of SQL + Python time of every HTTP request. Can exceed the window because workers run in parallel.",
            "filtercard", state.data.imported || SNAP || !s.requests ? "" : `<button class="btn ghost" id="reqHistOpen">Histogram</button>`) +
        (s.jobs ? stat("Background jobs", fDur(s.jobs_s), `${nf0.format(s.jobs)} runs · ${fPct(s.total_s ? 100 * s.jobs_s / s.total_s : 0)} of all time`,
            "Cron jobs, automation rules and module loading, timed from their log messages. They are part of the table totals but have no SQL / Python split.") : "") +
        `<div class="stat" data-tip="Time inside PostgreSQL vs everything else."><span class="k">SQL / Python</span>` +
        `<span class="v">${nf0.format(sqlPct)}% / ${nf0.format(100 - sqlPct)}%</span>` +
        `<div class="split"><i style="width:${sqlPct}%"></i><i style="width:${100 - sqlPct}%"></i></div>` +
        `<span class="s"><span class="legend-dot" style="background:#5b8def"></span>SQL ${fDur(s.sql_s)} ` +
        `<span class="legend-dot" style="background:#e6a35a"></span>Py ${fDur(s.python_s)}</span></div>` +
        stat("SQL queries", nf0.format(s.queries), s.requests ? nf1.format(s.queries / s.requests) + " per request" : "") +
        (sqData().n ? stat("Slow queries", nf0.format(sqData().n), `${fDur(sqData().total_s)} in all · longest ${fDur(sqData().max_s)} · ${plural(sqData().shapes, "shape")}`,
            "Queries of the PostgreSQL slow-query logs logged in the selection. Runs of one query with other values share a shape. List opens them.",
            "filtercard", `<button class="btn ghost" id="sqOpen">List</button>`) : "") +
        errorsCard(s, v.levels, errPct) +
        stat("Operations", nf0.format(s.operations), `${nf0.format(s.apps)} apps · ${nf0.format(s.types)} types`, "Distinct operations, Odoo apps and work types in the current selection.") +
        statusCard(s.status || []) + filterCard() + eventsCard() +
        (s.untimed ? stat("Untimed requests", nf0.format(s.untimed), "no timing data (older Odoo); counted as 0 s") : "") + ipCard();
    loadIps();
}

// ---- "Filter by IP": a card with what the average client IP of the selection did, and a List button opening a form
// with every IP (web/details.clients: every IP, whatever the IP filter keeps); click one to narrow the whole report to
// it (the global IP filter, setIps), again to show every client ----
let ipSeq = 0, ipKey = null, ipData = null, ipQuery = "";
const ipParams = () => { const p = selectionParams(); p.delete("ip"); return p; };
const ipReady = () => ipData && ipKey === ipParams().toString();
function ipCard() {
    if (state.data.imported || SNAP) return "";
    return `<div class="stat filtercard" id="ipCard" data-tip="${esc("What the client IPs did in the selection (the files, databases, time interval and filters, except the IP filter itself; assets and scanner probes left out). List shows every IP: click one to keep only its requests everywhere.")}">${ipCardHtml()}</div>`;
}
function ipCardHtml() {
    const d = ipReady() ? ipData : null;
    return `<span class="k">Filter by IP</span><span class="v">${d ? nf0.format(d.ips) : "…"}</span>` +
        `<span class="s">${!d ? "Loading…" : d.ips ? `the average IP: ${nf1.format(d.avg_requests)} requests, ${fDur(d.avg_seconds)} request time, active ${fSpan(d.avg_span_s)}` : "No request names a client IP"}</span>` +
        `<div class="btnrow"><button class="btn ghost" id="ipOpen"${d && d.ips ? "" : " disabled"}>List</button></div>`;
}
function loadIps() {
    if (ipReady() || !$("#ipCard")) return renderIpForm();
    const key = ipParams().toString(), seq = ++ipSeq;
    api("/api/clients?" + key).then(d => {
        if (seq !== ipSeq) return;
        ipKey = key;
        ipData = d;
        if ($("#ipCard")) $("#ipCard").innerHTML = ipCardHtml();
        renderIpForm();
    }).catch(e => { if (seq === ipSeq && $("#ipCard")) $("#ipCard").querySelector(".s").textContent = "Could not list the IPs: " + e.message; });
}
function openIps() {
    pushForm();
    form = {kind: "ips"};
    showForm("Client IPs", `<div id="ipSheet"></div>`, [{id: "ips", label: "IPs", html: `<div class="pane-card" id="ipBody"></div>`}], "event");
    renderIpForm();
    return true;
}
function renderIpForm() {
    if (!form || form.kind !== "ips" || !$("#ipBody")) return;
    const d = ipReady() ? ipData : null;
    if (!d) { $("#ipBody").innerHTML = `<span class="sub loading">Loading…</span>`; return; }
    const logins = d.rows.some(r => r.logins.length);
    $("#ipSheet").innerHTML = `<div class="mhead"><span><b>${plural(d.ips, "IP")}</b></span><span class="sub">the average IP: <b>${nf1.format(d.avg_requests)}</b> requests, ` +
        `<b>${fDur(d.avg_seconds)}</b> request time, active <b>${fSpan(d.avg_span_s)}</b> (first to last request)` +
        (d.other ? ` · ${nf0.format(d.other)} requests of more clients, not told apart` : "") + `</span></div>`;
    $("#ipBody").innerHTML = `<input type="search" id="ipFilter" placeholder="Search IPs${logins ? " or logins" : ""}…" spellcheck="false" value="${esc(ipQuery)}">` +
        `<div class="table-wrap"><table class="static" id="ipTbl"><thead><tr><th class="l">IP</th><th>requests</th><th>request time</th><th>avg ms</th>` +
        `<th class="l">active</th><th class="l">first → last</th>${logins ? `<th class="l">logins</th>` : ""}</tr></thead><tbody>${ipRows(d)}</tbody></table></div>` +
        `<span class="sub">${d.ips > d.rows.length ? `the ${nf0.format(d.rows.length)} busiest of ${nf0.format(d.ips)} · ` : ""}` +
        `click an IP to show only its requests everywhere, again to show every client` +
        (logins ? "" : " · no IP logged in during the log (an account is only known for an IP whose login is in it)") + `</span>`;
}
function ipRows(d) {
    const q = ipQuery.trim().toLowerCase(), logins = d.rows.some(r => r.logins.length);
    const rows = q ? d.rows.filter(r => (r.ip + " " + r.logins.join(" ")).toLowerCase().includes(q)) : d.rows;
    return rows.map(r => `<tr class="link${state.ips.includes(r.ip) ? " picked" : ""}" data-ip-pick="${esc(r.ip)}">` +
        `<td class="l">${state.ips.includes(r.ip) ? "✓ " : ""}${esc(r.ip)}</td><td style="color:${TONE.calls}">${nf0.format(r.requests)}</td>` +
        `<td>${fDur(r.seconds)}</td><td style="color:${TONE.avg_ms}">${nf0.format(r.avg_ms)}</td><td class="l">${fSpan(r.span_s)}</td>` +
        `<td class="l dim">${fStamp(r.first)} → ${fStamp(r.last)}</td>` +
        (logins ? `<td class="l dim" title="${esc(r.logins.join(", "))}">${esc(r.logins.join(", "))}</td>` : "") + `</tr>`).join("") ||
        `<tr><td class="empty" colspan="7">No IP matches</td></tr>`;
}
// ---- the request-duration filter: one custom condition of the domain (state.extraDomain), written
//      ["|", ["kind", "!=", "request"], ["duration ms", "in", spans]]: requests in those spans, everything else kept ----
function domNode(list, i) {                                   // a prefix list's item at i -> [node, next index]
    const t = list[i];
    if (t === "&" || t === "|") { const [a, j] = domNode(list, i + 1), [b, k] = domNode(list, j); return [[t, a, b], k]; }
    if (t === "!") { const [a, j] = domNode(list, i + 1); return [["!", a], j]; }
    return [t, i + 1];
}
function domConjuncts(list) {                                 // the top-level conditions joined with AND, as nodes
    const out = [], flat = n => Array.isArray(n) && n[0] === "&" && n.length === 3 ? (flat(n[1]), flat(n[2])) : out.push(n);
    for (let i = 0; i < (list || []).length;) { const [n, j] = domNode(list, i); flat(n); i = j; }
    return out;
}
const domPrefix = n => Array.isArray(n) && ["&", "|", "!"].includes(n[0]) ? [n[0]].concat(...n.slice(1).map(domPrefix)) : [n];
const isReqDur = n => Array.isArray(n) && n[0] === "|" && JSON.stringify(n[1]) === '["kind","!=","request"]' &&
    Array.isArray(n[2]) && n[2][0] === "duration ms" && n[2][1] === "in";
const reqDurSpans = () => (domConjuncts(state.extraDomain).find(isReqDur) || [, , [, , []]])[2][2];
function setReqDurSpans(spans) {                              // the extra domain with these spans (none: without the condition)
    const keep = domConjuncts(state.extraDomain).filter(n => !isReqDur(n));
    if (spans.length) keep.push(["|", ["kind", "!=", "request"], ["duration ms", "in", spans]]);
    const xd = [].concat(...keep.map(domPrefix));
    return xd.length ? xd : null;
}
async function setReqDur(spans) {
    state.extraDomain = setReqDurSpans(spans);
    await analyzeNow();
    openReqHist();
}

// the "Request time" statistic's popup: how long the requests of the selection took, their average marked. Click two
// bars to keep only the requests in the spans from one to the other (see pickDur); while that is on, the bars still count
// every request, so another range can be picked
let reqHistSeq = 0;
function openReqHist() {
    if (deltaOn()) return openReqHistDelta();
    const seq = ++reqHistSeq, s = view().stats, avg = s.requests ? 1000 * s.request_s / s.requests : null;
    $("#reqHistBody").innerHTML = `<div class="sub loading">Loading…</div>`;
    $("#reqHistModal").hidden = false;
    const p = selectionParams(), spans = reqDurSpans(), xd = setReqDurSpans([]);
    if (xd) p.set("xd", JSON.stringify(xd)); else p.delete("xd");
    api("/api/request_durations?" + p).then(d => {
        if (seq === reqHistSeq) $("#reqHistBody").innerHTML = durHist(d.durations, avg === null ? [] : [["avg", avg, TONE.avg_ms]], "requests", SNAP ? null : spans);
    }).catch(e => {
        if (seq === reqHistSeq) $("#reqHistBody").innerHTML = `<div class="sub err">Could not load the histogram: ${esc(e.message)}</div>`;
    });
}

function applyCollapsed() {
    for (const [name, panel] of [["hist", "#histPanel"], ["table", "#tablePanel"], ["sel", "#selPanel"], ["issues", "#issuesPanel"]]) {
        $(panel).classList.toggle("collapsed", state.hidden[name]);
        $(`[data-toggle="${name}"]`).textContent = state.hidden[name] ? "Show" : "Hide";
    }
}
