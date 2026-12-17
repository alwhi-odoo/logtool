"use strict";

/* The forms while the change from A to B is shown: an operation / app / type (openDetailDelta), a warning /
 * error (openIssueDelta), the Request time histogram. Each asks the server twice, once per interval, and shows
 * the change: its numbers, the details behind the grouping, the durations of both overlaid, the lines logged
 * during it, its operations; its raw lines are A's or B's (a switch).
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

const cmpParams = () => [selectionParams(state.interval), selectionParams(state.cmp)];
const factRow = (k, val, tip) => `<div class="fact"${tip ? ` data-tip="${esc(tip)}"` : ""}><span class="k">${k}</span><span class="val">${val}</span></div>`;
const CMP_SUB = `<span class="sub">change from <span class="cmpa">A</span> to <span class="cmpb">B</span></span>`;

// the sheet of an operation / app / type: its numbers, as the change from A to B
function dDetailFacts(by, a, b) {
    const ta = state.data.view.totals.total_s, tb = state.cmpData.view.totals.total_s, lone = !a || !b, r = b || a;
    const pct = (x, t) => !x ? 0 : by === "operation" ? (t ? 100 * x.total_s / t : 0) : x.pct_of_total_time;
    const val = (x, k, sum) => x ? x[k] ?? null : sum ? 0 : null;
    const D = (k, f, color, sum) => `<span${color ? ` style="color:${color}"` : ""} data-tip="${esc(dTip(val(a, k, sum), val(b, k, sum), f))}">` +
        `${dTxt(val(a, k, sum), val(b, k, sum), f)}</span>`;
    const job = r.unsplit_s > 0 && !(r.sql_s + r.python_s), bd = v => `<span class="badge b-${esc(v)}">${esc(v)}</span>`;
    return `<div class="facts">` +
        (by === "operation" ? factRow("Type", esc(r.family)) + factRow("App", esc(r.app)) : "") +
        (lone ? factRow("Found in", !a ? "B only (new)" : "A only (gone)") : "") +
        factRow("Calls", D("calls", nf0f, TONE.calls, true)) +
        factRow("Total time", `${D("total_s", fSec, null, true)} s · <span style="color:${heat(pct(b, tb) || pct(a, ta), SCALES.pct_of_total_time)}" ` +
            `data-tip="${esc(dTip(pct(a, ta), pct(b, tb), fPct, true))}">${dTxt(pct(a, ta), pct(b, tb), null, true)}</span> of all time`) +
        factRow("Average ms", D("avg_ms", nf0f, TONE.avg_ms)) +
        factRow("p95 · max", `${D("p95_s", fSec)} s · ${D("max_s", fSec)} s`) +
        (job ? factRow("SQL / Python", "not split (background job)")
             : factRow("SQL / Python", `${D("sql_s", fSec, null, true)} s · ${D("python_s", fSec, null, true)} s`) +
               factRow("Queries", `${D("queries_per_call", nf1f)} per call · ${D("ms_sql_per_query", nf1f)} ms each`)) +
        (val(a, "fails") || val(b, "fails") ? factRow("Failed", `${D("fails", nf0f, null, true)} · ` +
            `<span data-tip="${esc(dTip(val(a, "fail_pct"), val(b, "fail_pct"), fPct, true))}">${dTxt(val(a, "fail_pct"), val(b, "fail_pct"), null, true)}</span> of calls`) : "") +
        (val(a, "http_5xx") || val(b, "http_5xx") ? factRow("HTTP 5xx", D("http_5xx", nf0f, null, true)) : "") +
        (by === "operation" ? factRow("Bottleneck", a && b && a.bottleneck !== b.bottleneck ? bd(a.bottleneck) + " → " + bd(b.bottleneck) : bd(r.bottleneck)) : "") +
        `</div>`;
}

const dSpanFacts = (da, db) => [["First seen", "first"], ["Last seen", "last"]].map(([k, f]) =>
    factRow(k, `A ${da.found ? fStamp(da[f]) : "–"} · B ${db.found ? fStamp(db[f]) : "–"}`)).join("") +
    factRow("Active in", dTxt(da.found ? da.active_minutes : 0, db.found ? db.active_minutes : 0, nf0f) + " distinct minutes",
        dTip(da.active_minutes, db.active_minutes, nf0f));

/* ---- the details behind the grouping: each value's count in A and B ---------------------------- */
// fa, fb: the facts of A and B (see factsSection); lastFacts keeps them paired for "Load more"
function dFactsSection(fa, fb, what, owner, note, empty) {
    const details = [...new Set([...(fa || []), ...(fb || [])].map(f => f.detail))];
    const pairs = details.map(d => ({detail: d, pair: true, a: (fa || []).find(f => f.detail === d) || null, b: (fb || []).find(f => f.detail === d) || null}));
    if (!lastFacts || lastFacts.owner !== owner) lastFacts = {facts: [], owner};
    lastFacts.facts = lastFacts.facts.filter(f => !pairs.some(g => g.detail === f.detail)).concat(pairs);
    if (!pairs.length) return `<div class="sub">${empty || `Nothing was collapsed into this ${what}: no ids, clients or numbers were told apart.`}</div>`;
    const can = owner && !SNAP;
    return `<div class="sub srcnote">${note || `The ${what} collapses these into one row.`} Each value's count in A and in B, the biggest change first.` +
        (can ? ` <b>Click to filter</b> (both intervals).` : "") + `</div><div class="factgrid">` + pairs.map(f => dFactTable(f, owner)).join("") + `</div>`;
}

function dFactTable(f, owner) {
    const m = new Map();
    for (const [s, x] of [["a", f.a], ["b", f.b]]) {
        if (!x) continue;
        x.values.forEach(([v, n, who], i) => {
            const e = m.get(v) || {v, a: 0, b: 0, who: null, avg: {a: null, b: null}};
            e[s] = n;
            e.who = e.who || who;
            if (x.avg_ms) e.avg[s] = x.avg_ms[i];
            m.set(v, e);
        });
    }
    const vals = [...m.values()].sort((x, y) => Math.abs(y.b - y.a) - Math.abs(x.b - x.a) || (y.a + y.b) - (x.a + x.b));
    const shown = Math.min(factShown[f.detail] || FACT_CHUNK, vals.length);
    const filt = owner && ffFind(owner.by, owner.name), picked = new Set((filt && filt.facts[f.detail]) || []);
    const can = !!owner && !SNAP && !(owner.by === "issue" && ISSUE_UNFILTERABLE.includes(f.detail));
    const logins = vals.some(e => e.who), avg = !!((f.a && f.a.avg_ms) || (f.b && f.b.avg_ms));
    const rows = vals.slice(0, shown).map(e => {
        const ok = can && e.v !== FACT_OTHER;
        return `<tr${ok ? ` class="link${picked.has(e.v) ? " picked" : ""}" data-fact="${esc(f.detail)}" data-v="${esc(e.v)}"` : ""}>` +
            `<td class="l val">${esc(e.v)}</td>${logins ? `<td class="l dim">${e.who ? esc(e.who.join(", ")) : ""}</td>` : ""}` +
            `<td style="color:${TONE.calls}">${nf0.format(e.a)}</td><td style="color:${TONE.calls}">${nf0.format(e.b)}</td>` +
            `<td>${dTxt(e.a, e.b, nf0f)}</td>` +
            (avg ? `<td style="color:${TONE.avg_ms}" data-tip="${esc(dTip(e.avg.a, e.avg.b, nf0f))}">${dTxt(e.avg.a, e.avg.b, nf0f)}</td>` : "") + `</tr>`;
    }).join("");
    const tot = x => x ? nf0.format(x.total) : "0";
    return `<div class="factbox" data-factbox="${esc(f.detail)}"><div class="facthead"><b>${esc(f.detail)}</b>` +
        `<span class="sub">A ${tot(f.a)} · B ${tot(f.b)} in all</span></div>` +
        `<div class="table-wrap factwrap"><table class="facttbl static"><thead><tr><th class="l">value</th>${logins ? `<th class="l">accounts logged in from it</th>` : ""}` +
        `<th class="cmpa">A</th><th class="cmpb">B</th><th>change</th>${avg ? `<th data-tip="${esc(AVG_TIP)}">avg ms change</th>` : ""}</tr></thead><tbody>${rows}</tbody></table></div>` +
        loadMoreBtn("fact:" + f.detail, vals.length, shown) + `</div>`;
}

/* ---- how long the calls took, A and B overlaid ------------------------------------------------- */
// da, db: {bins, estimated} (see durHist); each side's bars show its share of its own calls, so two intervals of
// different lengths compare; marks: [[label, ms, color]]; picked: as durHist's
function dDurHist(da, db, marks, unit, picked = null) {
    const m = new Map();
    for (const [s, d] of [["a", da], ["b", db]])
        for (const [lo, hi, n] of (d && d.bins) || []) {
            const e = m.get(lo) || {lo, hi, a: 0, b: 0};
            e[s] = n;
            m.set(lo, e);
        }
    const bins = [...m.values()].sort((x, y) => x.lo - y.lo);
    if (!bins.length) return `<div class="sub">No timed ${unit} in A or B.</div>`;
    const na = bins.reduce((s, b) => s + b.a, 0), nb = bins.reduce((s, b) => s + b.b, 0);
    const share = (b, s) => (s === "a" ? na : nb) ? 100 * b[s] / (s === "a" ? na : nb) : 0;
    const W = 900, H = 280, L = 52, R = 12, T = 18, B = 40, w = (W - L - R) / bins.length;
    const top = niceMax(Math.max(1, ...bins.map(b => Math.max(share(b, "a"), share(b, "b")))));
    const y = v => T + (H - T - B) * (1 - v / top), every = Math.ceil(56 / w);
    const x = ms => {
        const i = bins.findIndex(b => b.hi === null || ms < b.hi);
        if (i < 0) return W - R;
        const {lo, hi} = bins[i], f = lo > 0 && hi ? Math.log(ms / lo) / Math.log(hi / lo) : .5;
        return L + (i + Math.min(1, Math.max(0, f))) * w;
    };
    let svg = [0, .5, 1].map(f => `<line x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}" class="grid"/>` +
        `<text x="${L - 6}" y="${y(top * f) + 4}" text-anchor="end" class="dim">${nf0.format(top * f)}%</text>`).join("");
    svg += bins.map((b, i) => {
        const v = `${b.lo}-${b.hi === null ? "" : b.hi}`, on = picked && picked.includes(v);
        const tip = `<b>${b.hi === null ? `≥ ${fMs(b.lo)}` : `${fMs(b.lo)} – ${fMs(b.hi)}`}</b>` +
            `<br>A ${nf0.format(b.a)} ${unit} · ${fPct(share(b, "a"))}<br>B ${nf0.format(b.b)} ${unit} · ${fPct(share(b, "b"))}` +
            (picked ? durPickTip(unit) : "");
        const bw = Math.max(1, (w - 2) / 2), dim = picked && picked.length && !on ? ` opacity=".35"` : "";
        const bar = (s, j) => b[s] ? `<rect x="${L + i * w + 1 + j * bw}" y="${y(share(b, s))}" width="${bw}" height="${H - B - y(share(b, s))}" fill="${CMP_COLOR[s.toUpperCase()]}" rx="1.5"${dim}/>` : "";
        return `<g data-tip="${esc(tip)}"${picked ? ` data-dur="${v}" data-di="${i}"` : ""}><rect class="dcol${on ? " on" : ""}" x="${L + i * w}" y="${T}" width="${w}" height="${H - T - B}"/>` +
            bar("a", 0) + bar("b", 1) + `</g>` + (i % every ? "" : `<text x="${L + i * w}" y="${H - B + 16}" text-anchor="middle" class="dim">${fMs(b.lo)}</text>`);
    }).join("");
    svg += marks.filter(k => k[1] != null).map(([k, ms, c], i) => {
        const at = x(ms), left = at > W - 140;
        return `<line x1="${at}" x2="${at}" y1="${T - 4}" y2="${H - B}" stroke="${c}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
            `<text x="${left ? at - 4 : at + 4}" y="${T + 6 + 16 * i}" text-anchor="${left ? "end" : "start"}" style="fill:${c}">${k} ${fMs(ms)}</text>`;
    }).join("");
    svg += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" class="dim">time per ${unit.replace(/s$/, "")} (log scale)</text>`;
    return `<div class="sub srcnote">How long the ${unit} took in <span class="cmpa">A</span> (${nf0.format(na)}) and in <span class="cmpb">B</span> ` +
        `(${nf0.format(nb)}): each bar is the share of that interval's ${unit} in one span of durations, so intervals of different lengths compare.` +
        ((da && da.estimated) || (db && db.estimated) ? ` Counts are estimated from a sample of the ${unit}.` : "") +
        ((da && da.unfiltered) || (db && db.unfiltered) ? ` Filtered on its durations: the bars count every ${unit.replace(/s$/, "")}, before the item filters, and the spans kept are highlighted.` : "") +
        `</div><svg class="durhist" viewBox="0 0 ${W} ${H}" role="img" aria-label="Durations in A and B">${svg}</svg>` + durPicked(picked, unit);
}

const avgMarks = (a, b) => [["A avg", a, CMP_COLOR.A], ["B avg", b, CMP_COLOR.B]];

/* ---- its operations, the lines logged during it, the slow queries that overlapped it ------------- */
function dOpsSection(da, db) {
    const pairs = dSort(pairRows(da.top_ops || [], db.top_ops || [], o => o.operation),
        p => Math.abs((p.b ? p.b.total_s : 0) - (p.a ? p.a.total_s : 0)), -1, false);
    const shown = Math.min(detailShown.ops, pairs.length), v = (x, k) => x ? x[k] : 0;
    const avg = x => x && x.calls ? 1000 * x.total_s / x.calls : null;
    return `<div class="sub srcnote">Every operation of this ${GROUP_LABEL[da.by || db.by]}, the biggest change in time first. Click one to open it.</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr><th class="l">operation</th><th>calls</th><th>total s</th><th>avg ms</th></tr></thead><tbody>` +
        pairs.slice(0, shown).map(p => `<tr class="link" data-open-op="${esc(p.r.operation)}"><td class="l">${esc(p.r.operation)}${ffBadge("operation", p.r.operation)}${newGone(p)}</td>` +
            dCell(v(p.a, "calls"), v(p.b, "calls"), nf0f, {color: TONE.calls}) +
            dCell(v(p.a, "total_s"), v(p.b, "total_s"), fSec, {}) +
            dCell(avg(p.a), avg(p.b), nf0f, {color: TONE.avg_ms}) + `</tr>`).join("") +
        `</tbody></table></div>` + loadMoreBtn("ops", pairs.length, shown);
}

function dSourcesSection(da, db, grouped) {
    const items = d => d.found ? d.sources.items : [];
    const pairs = dSort(pairRows(items(da), items(db), e => e.key), p => Math.abs((p.b ? p.b.n : 0) - (p.a ? p.a.n : 0)), -1, false);
    const shown = Math.min(detailShown.sources, pairs.length);
    if (!pairs.length) return `<div class="pane-head"><b>The lines</b></div><div class="sub">Nothing was matched in A or B. This needs the worker's INFO / DEBUG lines in the log.</div>`;
    return `<div class="pane-head"><b>The lines</b><span class="sub">A ${nf0.format(da.found ? da.sources.total : 0)} · B ${nf0.format(db.found ? db.sources.total : 0)} lines</span></div>` +
        `<div class="sub srcnote">Lines with no timing of their own that the same worker logged while ${grouped ? "these" : "this"} ran, ` +
        `in A and in B, the biggest change first.</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr><th class="l">line</th><th>times</th><th>avg ms</th></tr></thead><tbody>` +
        pairs.slice(0, shown).map(p => `<tr><td class="l" title="${esc(p.r.sample || p.r.key)}">${esc(p.r.key)}${newGone(p)}</td>` +
            dCell(p.a ? p.a.n : 0, p.b ? p.b.n : 0, nf0f, {color: TONE.calls}) +
            dCell(p.a ? p.a.avg_ms : null, p.b ? p.b.avg_ms : null, nf0f, {color: TONE.avg_ms}) + `</tr>`).join("") +
        `</tbody></table></div>` + loadMoreBtn("sources", pairs.length, shown);
}

function dSqDuring(sa, sb, grouped) {
    const head = `<div class="pane-head"><b>Slow queries during it</b><span class="sub">runs: A ${nf0.format(sa.runs)} · B ${nf0.format(sb.runs)}</span></div>`;
    const pairs = dSort(pairRows(sa.items, sb.items, x => x.shape), p => Math.abs((p.b ? p.b.total_s : 0) - (p.a ? p.a.total_s : 0)), -1, false);
    if (!pairs.length) return head + `<div class="sub">No slow query overlaps ${grouped ? "its operations' calls" : "its calls"} in A or B.</div>`;
    return head + `<div class="sub srcnote">The slow queries whose runs overlapped ${grouped ? "its operations" : "it"}, in A and in B, the biggest change in time first. Click one to open its longest run.</div>` +
        `<div class="table-wrap occwrap"><table class="static occtbl"><thead><tr><th>runs</th><th>total s</th><th class="l">SQL (shape)</th></tr></thead><tbody>` +
        pairs.map(p => `<tr class="link" data-sq-open="${esc(p.r.id)}">` + dCell(p.a ? p.a.n : 0, p.b ? p.b.n : 0, nf0f, {color: TONE.calls}) +
            dCell(p.a ? p.a.total_s : 0, p.b ? p.b.total_s : 0, fSec, {}) +
            `<td class="l op sqhead" title="${esc(p.r.head)}">${esc(p.r.head)}${newGone(p)}</td></tr>`).join("") + `</tbody></table></div>`;
}

/* ---- the raw lines: A's or B's ---------------------------------------------------------------- */
// urls: {A, B} of the /api/*_lines request; n: {A, B} occurrences counted; the side shown stays from form to form
let rawSide = "A";
function loadRawSides(urls, n, timed, ident, picked) {
    if (!picked && !n[rawSide] && n[rawSide === "A" ? "B" : "A"]) rawSide = rawSide === "A" ? "B" : "A";   // a form opens on a side with some
    loadRawLines(urls[rawSide], n[rawSide], timed, ident, {urls, n, timed, ident});
}
const rawSideSwitch = () => !raw.alt ? "" : `<span class="seg" data-tip="Comparing: the raw lines of one interval at a time.">` +
    ["A", "B"].map(s => `<button class="btn ghost${s === rawSide ? " on" : ""}" data-raw-side="${s}">${s}</button>`).join("") + `</span>`;
function setRawSide(s) {
    if (!raw.alt || s === rawSide) return;
    rawSide = s;
    $("#rawOcc").innerHTML = `<div class="pane-card"><div class="sub loading">Finding occurrences…</div></div>`;
    loadRawSides(raw.alt.urls, raw.alt.n, raw.alt.timed, raw.alt.ident, true);
}

/* ---- the forms ------------------------------------------------------------------------------- */
function openDetailDelta(by, name) {
    const ra = onSide("A", () => detailRow(by, name)), rb = onSide("B", () => detailRow(by, name));
    if (!ra && !rb && !ffFind(by, name)) return false;
    pushForm();
    if (!restoringForm) {
        detailShown = {ops: DETAIL_CHUNK.ops, sources: DETAIL_CHUNK.sources};
        factShown = {};
    }
    form = {kind: "detail", by, name};
    const seq = ++detailSeq;
    raw.seq++;
    lastDetail = null;
    const grouped = by !== "operation", loading = `<div class="sub loading">Loading…</div>`, gone = `No ${GROUP_LABEL[by]} occurrence is left in A or B with the current filters.`;
    const sheet = `<div class="mhead"><span class="badge b-mixed">${GROUP_LABEL[by]}</span><b class="mname">${esc(name)}</b>${CMP_SUB}${selButton()}</div>` +
        (by === "operation" && opHint(name) ? `<div class="sub hint">${opHint(name)}</div>` : "") +
        (ra || rb ? dDetailFacts(by, ra, rb) : `<div class="sub hint">${gone}</div>`);
    const cron = by === "operation" && name.startsWith("cron: ") && !SNAP;
    const sqDuring = (onSide("A", sqData).n || onSide("B", sqData).n) && !SNAP;
    const tabs = [{id: "details", label: "Details behind the grouping", html: `<div id="factsSection">${loading}</div>`},
                  {id: "durations", label: "Histogram", html: `<div class="pane-card" id="durSection">${loading}</div>`},
                  {id: "failures", label: "Failures", html: `<div class="pane-card" id="failSection">${loading}</div>`}];
    if (cron) tabs.push({id: "meanwhile", label: "Requests during runs", html: `<div class="pane-card" id="cronReqSection">${loading}</div>`});
    if (grouped) tabs.push({id: "ops", label: "Operations", html: `<div class="pane-card" id="opsSection">${loading}</div>`});
    tabs.push({id: "sources", label: "Logged during", html: `<div class="pane-card" id="srcSection">${loading}</div>` +
        (sqDuring ? `<div class="pane-card" id="sqDuring">${loading}</div>` : "") + `<div id="loggedFacts">${loading}</div>`});
    if (!SNAP) tabs.push({id: "raw", label: "Raw log lines", html: rawSection()});
    showForm(DETAIL_TITLE[by], sheet, tabs, by);
    const [pa, pb] = cmpParams(), owner = {by, name}, what = grouped ? GROUP_LABEL[by] : "operation name";
    for (const p of [pa, pb]) { p.set("by", by); p.set("name", name); }
    const fail = (ids, e) => { for (const id of ids) { const el = $(id); if (el && el.querySelector(".loading")) el.innerHTML = `<div class="sub err">Could not load: ${esc(e.message)}</div>`; } };
    if (cron) Promise.all([api("/api/cron_requests?" + pa), api("/api/cron_requests?" + pb)]).then(([ca, cb]) => {
        if (seq !== detailSeq) return;
        const facts = $("#mSheet .facts");
        if (facts) facts.insertAdjacentHTML("beforeend", factRow("Avg request during runs", `<span style="color:${TONE.avg_ms}">${dTxt(ca.avg_ms, cb.avg_ms, fMs)}</span>`, dTip(ca.avg_ms, cb.avg_ms, fMs)));
        setTabLabel("meanwhile", `Requests during runs (A ${nf0.format(ca.requests)} · B ${nf0.format(cb.requests)})`);
        $("#cronReqSection").innerHTML = `<div class="sub srcnote">The requests that ran while one of its runs ran: A ${plural(ca.requests, "request")} during ${plural(ca.runs, "run")}, ` +
            `B ${plural(cb.requests, "request")} during ${plural(cb.runs, "run")}.</div>` + dDurHist(ca.durations, cb.durations, avgMarks(ca.avg_ms, cb.avg_ms), "requests");
    }).catch(e => { if (seq === detailSeq) fail(["#cronReqSection"], e); });
    if (sqDuring) Promise.all([api("/api/op_slowq?" + pa), api("/api/op_slowq?" + pb)]).then(([sa, sb]) => {
        if (seq === detailSeq) $("#sqDuring").innerHTML = dSqDuring(sa, sb, grouped);
    }).catch(e => { if (seq === detailSeq) fail(["#sqDuring"], e); });
    // a row on one side only: an HTML export carries no details for the other side, which then has none
    const side = p => api("/api/detail?" + p).catch(err => ({found: false, err}));
    Promise.all([side(pa), side(pb)]).then(([da, db]) => {
        if (seq !== detailSeq) return;
        if (da.err && db.err) throw da.err;
        $("#factsSection").innerHTML = dFactsSection(da.facts, db.facts, what, owner);
        $("#loggedFacts").innerHTML = `<div class="pane-card logged-card"><div class="pane-head"><b>Details in these lines</b></div>` +
            dFactsSection(da.logged_facts, db.logged_facts, what, owner, loggedNote(grouped), loggedEmpty(grouped)) + `</div>`;
        if (!da.found && !db.found) {
            for (const id of ["#opsSection", "#srcSection", "#durSection", "#failSection", "#rawOcc"]) if ($(id)) $(id).innerHTML = `<div class="sub">${gone}</div>`;
            return;
        }
        lastDetail = {by, name, r: rb || ra, d: db.found ? db : da, dd: [da, db]};
        const facts = $("#mSheet .facts");
        if (facts) facts.insertAdjacentHTML("beforeend", dSpanFacts(da, db));
        const f = !SNAP && ffFind(by, name), dur = d => d.found ? d.durations : null;
        $("#durSection").innerHTML = dDurHist(dur(da), dur(db), avgMarks(ra && ra.avg_ms, rb && rb.avg_ms), "calls", SNAP ? null : (f && f.facts[DUR_FACT]) || []);
        if (grouped) { $("#opsSection").innerHTML = dOpsSection(da, db); setTabLabel("ops", `Operations (${nf0.format(new Set([...(da.top_ops || []), ...(db.top_ops || [])].map(o => o.operation)).size)})`); }
        $("#srcSection").innerHTML = dSourcesSection(da, db, grouped);
        $("#failSection").innerHTML = dFailuresSection(da.failures, db.failures);
        if (!SNAP) loadRawSides({A: "/api/op_lines?" + pa, B: "/api/op_lines?" + pb}, {A: ra ? ra.calls : 0, B: rb ? rb.calls : 0}, true, {by, name});
    }).catch(e => {
        if (seq === detailSeq) fail(["#factsSection", "#loggedFacts", "#durSection", "#failSection", "#opsSection", "#srcSection", "#rawOcc"], e);
    });
    return true;
}

// the Failures tab, as the change from A to B: causes, HTTP statuses, the errors logged while its calls ran
function dFailuresSection(fa, fb) {
    const none = {fails: 0, causes: [], statuses: [], errors: []};
    fa = fa || none; fb = fb || none;
    if (!fa.fails && !fb.fails) return `<div class="sub srcnote">No call failed in A or in B. ${FAIL_WHAT}</div>`;
    const tbl = (title, head, as, bs, keyOf, label, n, attrs) => {
        const pairs = pairRows(as, bs, keyOf);
        return !pairs.length ? "" : `<div class="pane-head"><b>${title}</b></div><div class="table-wrap formtbl"><table class="static"><thead><tr>${head}</tr></thead><tbody>` +
            pairs.map(p => `<tr${attrs ? attrs(p.r) : ""}>${label(p.r)}` + dCell(p.a ? n(p.a) : 0, p.b ? n(p.b) : 0, nf0f, {color: TONE.calls}) + `</tr>`).join("") +
            `</tbody></table></div>`;
    };
    return `<div class="sub srcnote">Failed calls: A ${nf0.format(fa.fails)} · B ${nf0.format(fb.fails)}. ${FAIL_WHAT}</div>` +
        tbl("Why", `<th class="l">cause</th><th>calls</th>`, fa.causes, fb.causes, x => x[0], r => `<td class="l">${esc(r[0])}</td>`, x => x[1]) +
        tbl("HTTP statuses", `<th class="l">status</th><th>calls</th>`, fa.statuses, fb.statuses, x => x[0], r => `<td class="l">${esc(r[0])}</td>`, x => x[1]) +
        tbl("Errors logged while they ran", `<th class="l">level</th><th class="l">message</th><th>times logged</th>`, fa.errors, fb.errors,
            e => [e.level, e.logger, e.message].join("\x1f"), e => `<td class="l">${esc(e.level)}</td><td class="l" title="${esc(e.logger)}">${esc(e.message)}</td>`, e => e.n,
            e => ` class="link" data-open-issue="${esc(JSON.stringify([e.level, e.logger, e.message]))}"`);
}

function dIssueOps(a, b) {
    const pairs = dSort(pairRows(a ? a.ops : [], b ? b.ops : [], o => o[0]), p => Math.abs((p.b ? p.b[1] : 0) - (p.a ? p.a[1] : 0)), -1, false);
    if (!pairs.length) return `<div class="sub">Not logged during a request or job in A or B.</div>`;
    return `<div class="sub srcnote">The operation each worker was running when it logged this, in A and in B, the biggest change first. Click one to open it.</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr><th class="l">operation</th><th>times logged</th></tr></thead><tbody>` +
        pairs.map(p => `<tr class="link" data-open-op="${esc(p.r[0])}"><td class="l">${esc(p.r[0])}${newGone(p)}</td>` +
            dCell(p.a ? p.a[1] : 0, p.b ? p.b[1] : 0, nf0f, {color: TONE.calls}) + `</tr>`).join("") + `</tbody></table></div>`;
}

function openIssueDelta(key) {
    const k = issueKeyOf(key), ra = state.data.view.issues.find(x => sameIssue(x, key)), rb = state.cmpData.view.issues.find(x => sameIssue(x, key));
    if (!ra && !rb && !ffFind("issue", k)) return false;
    pushForm();
    if (!restoringForm) factShown = {};
    form = {kind: "issue", key: k};
    const seq = ++detailSeq;
    raw.seq++;
    const r = rb || ra, warn = key.level === "WARNING", n = x => x ? x.n : 0;
    const head = `<div class="mhead"><span class="badge ${warn ? "b-mixed" : "b-slow-queries"}">${esc(key.level)}</span>` +
        `<span><b>${dTxt(n(ra), n(rb), nf0f)}</b> times</span><span class="sub">A ${nf0.format(n(ra))} · B ${nf0.format(n(rb))}</span>${CMP_SUB}${selButton()}</div>`;
    const seen = (lbl, f) => factRow(lbl, `A ${ra ? fStamp(ra[f]) : "–"} · B ${rb ? fStamp(rb[f]) : "–"}`);
    const sheet = head + `<div class="msg-block"><span class="k">Message <span class="sub">numbers and ids replaced by #, so repeats group together</span></span><pre class="full">${esc(key.message)}</pre></div>` +
        (r ? `<div class="facts">` + factRow("Logger", esc(r.logger)) + (r.exc ? factRow("Exception", esc(r.exc)) : "") + (r.src ? factRow("Source", esc(r.src)) : "") +
            seen("First seen", "first") + seen("Last seen", "last") + `</div>` : "");
    const owner = {by: "issue", name: k}, loading = `<div class="sub loading">Loading…</div>`;
    const tabs = [{id: "details", label: "Details behind the grouping", html: `<div id="factsSection">${loading}</div>`},
                  {id: "ops", label: "Parent operations", html: `<div class="pane-card">${dIssueOps(ra, rb)}</div>`}];
    if (!SNAP) tabs.push({id: "raw", label: "Raw log lines", html: rawSection(r && r.sample)});
    showForm(warn ? "Warning details" : "Error details", sheet, tabs, warn ? "WARNING" : "ERROR");
    const [pa, pb] = cmpParams();
    for (const p of [pa, pb]) { p.set("level", key.level); p.set("logger", key.logger); p.set("msg", key.message); }
    Promise.all([api("/api/issue_detail?" + pa), api("/api/issue_detail?" + pb)]).then(([da, db]) => {
        if (seq === detailSeq) $("#factsSection").innerHTML = dFactsSection(da.facts, db.facts, "message template", owner);
    }).catch(() => {
        if (seq === detailSeq) $("#factsSection").innerHTML = dFactsSection(ra && ra.facts, rb && rb.facts, "message template", owner);   // the top values will do
    });
    if (!SNAP) loadRawSides({A: "/api/issue_lines?" + pa, B: "/api/issue_lines?" + pb}, {A: n(ra), B: n(rb)}, false,
        {level: key.level, logger: key.logger, msg: key.message});
    return true;
}

// the Request time statistic's popup: every request of A and of B
function openReqHistDelta() {
    const seq = ++reqHistSeq, avg = s => s.requests ? 1000 * s.request_s / s.requests : null;
    const [pa, pb] = cmpParams();
    $("#reqHistBody").innerHTML = `<div class="sub loading">Loading…</div>`;
    $("#reqHistModal").hidden = false;
    Promise.all([api("/api/request_durations?" + pa), api("/api/request_durations?" + pb)]).then(([da, db]) => {
        if (seq === reqHistSeq) $("#reqHistBody").innerHTML = dDurHist(da.durations, db.durations,
            avgMarks(avg(state.data.view.stats), avg(state.cmpData.view.stats)), "requests");
    }).catch(e => {
        if (seq === reqHistSeq) $("#reqHistBody").innerHTML = `<div class="sub err">Could not load the histogram: ${esc(e.message)}</div>`;
    });
}
