"use strict";

/* The details popups: one warning / error (openIssue), one operation / app / type (openDetail) with its
 * histograms (when its calls happened, how long they took) and a cron job's requests, the Select button of a form.
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

/* ---- popup with everything about one warning / error ------------------------------------------- */
function issueOpsTable(r) {
    if (!r.ops.length) return `<div class="sub">Not logged during a request or job (start-up, another process, or a worker with no matching request).</div>`;
    return `<div class="sub srcnote">The operation each worker was running when it logged this, matched by worker and time. Click one to open it.` +
        (r.unattributed ? ` ${nf0.format(r.unattributed)} not tied to any request.` : "") + `</div>` +
        `<div class="table-wrap formtbl"><table class="static"><thead><tr><th class="l">operation</th><th>times logged</th><th>share</th></tr></thead><tbody>` +
        r.ops.map(([o, c]) => `<tr class="link" data-open-op="${esc(o)}"><td class="l">${esc(o)}</td><td style="color:${TONE.calls}">${nf0.format(c)}</td><td>${fPct(r.n ? 100 * c / r.n : 0)}</td></tr>`).join("") +
        `</tbody></table></div>` + (r.ops_n > r.ops.length ? `<div class="sub">…and ${nf0.format(r.ops_n - r.ops.length)} more operations</div>` : "");
}

// "Select" in a form's sheet: the same as right-clicking its row (a histogram item, a row of the selected items table)
const formSelected = () => !form ? false : form.kind === "slowq" ? isSqPicked(form.shape) : form.kind === "event" ? isSelEvent(...form.ev.slice(0, 3)) : form.kind === "sqtotal" ? isSqPicked(SQ_ALL) : form.kind === "evkind" || form.kind === "ips" || form.kind === "sqlist" || form.kind === "evlist" ? false : form.kind === "issue"
    ? state.issueTags.some(t => sameIssue(t, {level: form.key[0], logger: form.key[1], message: form.key[2]}))
    : isPicked(form.by, form.name);
const selButton = () => `<button class="btn ghost selbtn${formSelected() ? " on" : ""}" id="formSel"` +
    ` data-tip="Selected items are plotted on the histogram and listed in the selected items table.">${formSelected() ? "★ Selected" : "☆ Select"}</button>`;

function toggleFormSelect() {
    if (!form) return;
    if (form.kind === "slowq") return form.shape && toggleSqTag(form.shape);
    if (form.kind === "sqtotal") return toggleSqTag(SQ_ALL);
    if (form.kind === "event") return toggleSelEvent(form.ev);
    if (form.kind === "issue") {
        const k = {level: form.key[0], logger: form.key[1], message: form.key[2]}, i = state.issueTags.findIndex(t => sameIssue(t, k));
        if (i >= 0) removeIssueTag(i); else addIssueTag(k);
    } else {
        const i = state.histTags.findIndex(t => t.by === form.by && t.term === form.name);
        if (i >= 0) removeHistTag(i); else addHistTag({by: form.by, term: form.name, label: form.name});
    }
}

function renderFormSelect() {
    const b = $("#formSel");
    if (!b) return;
    b.classList.toggle("on", formSelected());
    b.textContent = formSelected() ? "★ Selected" : "☆ Select";
}

function openIssue(key) {
    if (!state.data) return;
    if (deltaOn()) return openIssueDelta(key);
    const v = view(), r = v.issues.find(x => sameIssue(x, key)), k = issueKeyOf(key);
    if (!r && !ffFind("issue", k)) return false;
    pushForm();
    if (!restoringForm) factShown = {};
    form = {kind: "issue", key: k};
    const seq = ++detailSeq;
    raw.seq++;                                                          // occurrences of the previous form must not land here
    const total = v.levels.errors + v.levels.warnings;
    const fact = (name, val) => val ? `<div class="fact"><span class="k">${name}</span><span class="val">${esc(val)}</span></div>` : "";
    const head = `<div class="mhead"><span class="badge ${key.level === "WARNING" ? "b-mixed" : "b-slow-queries"}">${esc(key.level)}</span>` +
        (r ? `<span><b>${nf0.format(r.n)}</b> times</span><span class="sub">${fPct(total ? 100 * r.n / total : 0)} of all warnings and errors</span>`
           : `<span class="sub">no occurrence left with the current filters</span>`) + selButton() + `</div>`;
    const sheet = head +
        `<div class="msg-block"><span class="k">Message <span class="sub">numbers and ids replaced by #, so repeats group together</span></span><pre class="full">${esc(key.message)}</pre></div>` +
        (r ? `<div class="facts">` + fact("Logger", r.logger) + fact("Exception", r.exc) + fact("Source", r.src) + fact("First seen", fStamp(r.first)) + fact("Last seen", fStamp(r.last)) + `</div>` : "");
    const owner = {by: "issue", name: k}, sig = r ? {base: r.n, unit: "occurrences", span: spanSecs(r.first, r.last)} : null;
    const tabs = [
        {id: "details", label: "Details behind the grouping", html: `<div id="factsSection">${factsSection(r ? r.facts : [], "message template", owner, null, null, sig)}</div>`},
        {id: "ops", label: r ? `Parent operations (${nf0.format(r.ops_n)})` : "Parent operations", html: `<div class="pane-card">${r ? issueOpsTable(r) : `<div class="sub">No occurrence left with the current filters.</div>`}</div>`},
        {id: "durations", label: "Histogram", html: `<div class="pane-card">${r && r.hist && state.data.hist ? freqHist(r.hist, state.data.hist.base, "occurrences")
            : `<div class="sub">No occurrence left with the current filters.</div>`}</div>`},
    ];
    if (!state.data.imported && !SNAP) tabs.push({id: "raw", label: "Raw log lines", html: rawSection(r && r.sample)});
    showForm(key.level === "WARNING" ? "Warning details" : "Error details", sheet, tabs, key.level === "WARNING" ? "WARNING" : "ERROR");
    if (state.data.imported) return true;                               // no log behind an imported summary
    const p = selectionParams();
    p.set("level", key.level);
    p.set("logger", key.logger);
    p.set("msg", key.message);
    api("/api/issue_detail?" + p).then(d => {                          // every kept value, not only the top few
        if (seq !== detailSeq || !d.facts) return;
        $("#factsSection").innerHTML = factsSection(d.facts, "message template", owner, null, null, sig);
    }).catch(() => { /* the top values shown already will do */ });
    if (SNAP) return true;
    if (r) loadRawLines("/api/issue_lines?" + p, r.n, false, {level: key.level, logger: key.logger, msg: key.message});
    else $("#rawOcc").innerHTML = `<div class="sub">No occurrence left with the current filters.</div>`;
    return true;
}

/* ---- popup with everything about one operation / app / type ------------------------------------ */
const DETAIL_TITLE = {operation: "Operation details", app: "App details", family: "Type details"};
const DETAIL_CHUNK = {ops: 25, sources: 20};   // items revealed per "Load more" click
let detailShown = {ops: DETAIL_CHUNK.ops, sources: DETAIL_CHUNK.sources};  // how many rows of each list are shown, reset per form
let lastDetail = null;  // {by, name, r, d} of the open form, so "Load more" can re-render its lists without another request

const detailRow = (by, name) => by === "operation" ? opRows().find(r => r.operation === name)
    : ((state.data && view().groups[by]) || []).find(r => groupName(r, by) === name);

function detailFacts(by, r) {
    const job = r.unsplit_s > 0 && !(r.sql_s + r.python_s);
    const total = view().totals.total_s, pct = by === "operation" ? (total ? 100 * r.total_s / total : 0) : r.pct_of_total_time;
    const f = (k, val) => `<div class="fact"><span class="k">${k}</span><span class="val">${val}</span></div>`;
    const fc = (k, val, color) => `<div class="fact"><span class="k">${k}</span><span class="val" style="color:${color}">${val}</span></div>`;
    const pctColor = heat(pct, SCALES.pct_of_total_time);
    return `<div class="facts">` +
        (by === "operation" ? f("Type", esc(r.family)) + f("App", esc(r.app)) : "") +
        fc("Calls", nf0.format(r.calls), TONE.calls) +
        f("Total time", `${fSec(r.total_s)} s · <span style="color:${pctColor}">${fPct(pct)} of all time</span>`) +
        f("Average · p95 · max", `<span style="color:${TONE.avg_ms}">${nf0.format(r.avg_ms)} ms</span> · ${fSec(r.p95_s)} s · ${fSec(r.max_s)} s`) +
        (job ? f("SQL / Python", "not split (background job)") : f("SQL / Python", `${fSec(r.sql_s)} s · ${fSec(r.python_s)} s`) +
            f("Queries", `${nf1.format(r.queries_per_call)} per call · ${nf1.format(r.ms_sql_per_query)} ms each`)) +
        (r.fails ? f("Failed", `${nf0.format(r.fails)} · ${fPct(r.fail_pct)} of calls`) : "") +
        (r.http_5xx ? f("HTTP 5xx", nf0.format(r.http_5xx)) : "") +
        (by === "operation" ? f("Bottleneck", `<span class="badge b-${esc(r.bottleneck)}">${esc(r.bottleneck)}</span>`) : "") + `</div>`;
}

function lineBlock(line, label, extra) {
    return `<div class="exline"><div class="exhead"><span>${label}${extra ? ` <span class="sub">${extra}</span>` : ""}</span>` +
        `<button class="btn ghost" data-copy="${esc(line)}">Copy</button></div><pre class="full">${esc(line)}</pre></div>`;
}

function loadMoreBtn(key, total, shown) {
    return total > shown
        ? `<button class="btn ghost loadmore" data-load-more="${esc(key)}">Load more <span class="sub">(${nf0.format(shown)} of ${nf0.format(total)} shown)</span></button>` : "";
}

// why its calls failed (see the parser's facts.failure): by cause, by HTTP status, the ERRORs logged while they ran
const FAIL_WHAT = "A call fails on an HTTP 5xx, a 4xx other than 404, an ERROR logged while it ran (Odoo answers a failed " +
    "RPC call, a UserError or an AccessError, with HTTP 200: its ERROR line is what tells), or a cron / automation run that ended failed or was killed.";
function failuresSection(f, calls) {
    if (!f || !f.fails) return `<div class="sub srcnote">No call failed. ${FAIL_WHAT}</div>`;
    const tbl = (head, rows) => `<div class="table-wrap formtbl"><table class="static"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    const share = n => `<td>${fPct(calls ? 100 * n / calls : 0)}</td>`;
    return `<div class="sub srcnote">${plural(f.fails, "call")} failed, ${fPct(calls ? 100 * f.fails / calls : 0)} of them. ${FAIL_WHAT}</div>` +
        `<div class="pane-head"><b>Why</b><span class="sub">a call can have several causes</span></div>` +
        tbl(`<th class="l">cause</th><th>calls</th><th>of calls</th>`,
            f.causes.map(([c, n]) => `<tr><td class="l">${esc(c)}</td><td style="color:${TONE.calls}">${nf0.format(n)}</td>${share(n)}</tr>`).join("")) +
        (f.statuses.length ? `<div class="pane-head"><b>HTTP statuses</b></div>` +
            tbl(`<th class="l">status</th><th>calls</th><th>of calls</th>`,
                f.statuses.map(([st, n]) => `<tr><td class="l">${esc(st)}</td><td style="color:${TONE.calls}">${nf0.format(n)}</td>${share(n)}</tr>`).join("")) : "") +
        (f.errors.length ? `<div class="pane-head"><b>Errors logged while they ran</b><span class="sub">click one to open it</span></div>` +
            tbl(`<th class="l">level</th><th class="l">message</th><th>times logged</th>`,
                f.errors.map(e => `<tr class="link" data-open-issue="${esc(JSON.stringify([e.level, e.logger, e.message]))}"><td class="l">${esc(e.level)}</td>` +
                    `<td class="l" title="${esc(e.logger)}">${esc(e.message)}</td><td style="color:${TONE.calls}">${nf0.format(e.n)}</td></tr>`).join("")) +
            (f.errors_n > f.errors.length ? `<div class="sub">…and ${nf0.format(f.errors_n - f.errors.length)} more messages</div>` : "") : "");
}

// the operations of an app / type: the rows of the main table (the selection's 5,000 busiest operations) that belong to it
function opsSection(d) {
    const rows = opRows().filter(r => groupName(r, d.by) === d.name), shown = Math.min(detailShown.ops, rows.length);
    return `<div class="sub srcnote">Every operation of this ${GROUP_LABEL[d.by]}, with the main table's columns` +
        (rows.length < (d.ops_n || 0) ? ` (${nf0.format(rows.length)} of its ${nf0.format(d.ops_n)}: those among the 5,000 busiest of the selection)` : "") + `.</div>` +
        formOpsTable(rows, shown) + loadMoreBtn("ops", rows.length, shown);
}

function sourcesSection(d, grouped) {
    const s = d.sources, sig = detailSig(d);
    const shown = Math.min(detailShown.sources, s.items.length);
    let h = `<div class="pane-head"><b>The lines</b>${s.total ? `<span class="sub">${nf0.format(s.total)} lines, ${nf0.format(s.distinct)} distinct</span>` : ""}</div>`;
    h += s.items.length
        ? `<div class="sub srcnote">Lines with no timing of their own (ORM calls, add-on messages) that the same worker logged while ` +
          `${grouped ? "these" : "this"} ran, matched by worker and time. They inherit the timing above, so each one shows what ` +
          `${grouped ? "they" : "it"} cost.</div>` +
          s.items.slice(0, shown).map(e => `<details class="src"><summary><span class="skey">${esc(e.key)}</span><span class="n"><span style="color:${TONE.calls}">${nf0.format(e.n)} ×</span></span>` +
              (sig ? `<span class="sig" data-tip="${esc(sigTip(sig))}">${sigText(e.n, sig, true)}</span>` : "") +
              (e.avg_ms != null ? `<span class="sig" data-tip="${esc(`Average time of the ${nf0.format(e.runs)} requests / jobs that logged this line.`)}">` +
                  `<span style="color:${TONE.avg_ms}">${nf0.format(e.avg_ms)} ms</span> <span class="sub">avg</span></span>` : "") + `</summary>` +
              (e.sample ? lineBlock(e.sample, "example") : "") +
              (grouped && e.ops.length ? `<div class="sub">during ${e.ops.map(([o, n]) => `${esc(o)} × <span style="color:${TONE.calls}">${nf0.format(n)}</span>`).join(", ")}</div>` : "") + `</details>`).join("") +
          loadMoreBtn("sources", s.items.length, shown)
        : `<div class="sub">Nothing was matched. This needs the worker's INFO / DEBUG lines in the log (for example the <code>odoo.api</code> ` +
          `<code>call model().method(…)</code> lines that <code>--log-level=debug</code> writes).</div>`;
    return h;
}

const detailSig = d => d && d.calls ? {base: d.calls, unit: "calls", span: spanSecs(d.first, d.last)} : null;

// how long the calls took: one bar per duration bin (ms, even steps on a log scale; see DUR_EDGES in web/durations.py), with
// the row's average, median and p95 marked. r: the row (null when the filters left none of it). Clicking a bar
// toggles an item filter on that span of durations (DUR_FACT)
const fMs = ms => ms >= 1000 ? `${+(ms / 1000).toFixed(2)} s` : ms >= 10 ? `${nf0.format(ms)} ms` : `${+ms.toFixed(2)} ms`;
const DUR_FACT = "duration ms";
const durationsSection = (d, r) => {
    const o = !state.data.imported && !SNAP && formOwner(), f = o && ffFind(o.by, o.name);
    return durHist(d.durations, r ? [["avg", r.avg_ms, TONE.avg_ms], ["median", 1000 * r.p50_s, "#7fd18b"], ["p95", 1000 * r.p95_s, "#ef8a5a"]] : [],
        "calls", o ? (f && f.facts[DUR_FACT]) || [] : null);
};

// picked: what a bar says on hover, and the line under a histogram filtered on its spans (Clear drops the filter)
const durPickTip = unit => `<span class="scale">Click a bar to start a range of spans, then another one (or the same one again) to keep only the ${unit} in it.</span>`;
const durPicked = (picked, unit) => picked && picked.length ? `<div class="pane-tools"><span class="sub">Filtered to the ${unit} of ${plural(picked.length, "span")} of durations, highlighted.</span>` +
    `<span class="grow"></span><button class="btn ghost" data-dur-clear="1">Clear</button></div>` : "";

// a click on a duration bar: the first marks where a range starts, the second picks the spans from there to it, which
// become the filter (the request time popup's custom condition, else the form's item filter); Esc drops the start
let durAnchor = null;                                     // {svg, i}: the bar clicked first
function pickDur(g) {
    const svg = g.closest("svg"), i = +g.dataset.di;
    if (!durAnchor || durAnchor.svg !== svg) {
        svg.querySelectorAll(".anchor").forEach(x => x.classList.remove("anchor"));
        durAnchor = {svg, i};
        g.classList.add("anchor");
        g.querySelector(".dcol").classList.add("anchor");
        return;
    }
    const a = Math.min(durAnchor.i, i), b = Math.max(durAnchor.i, i);
    durAnchor = null;
    const vals = [...svg.querySelectorAll("g[data-dur]")].filter(x => +x.dataset.di >= a && +x.dataset.di <= b).map(x => x.dataset.dur);
    return setDur(svg, vals);
}
function setDur(el, vals) {
    durAnchor = null;
    if (el.closest("#reqHistBody")) return setReqDur(vals);
    const o = formOwner();
    if (o) setFact(o.by, o.name, DUR_FACT, vals);
}

// when the calls (occurrences, runs) happened over the time interval shown (the whole log without one), like the
// main histogram's bars: rows [[bucket start minute, how many, sql s, python s, unsplit s, failed]] of `base` minutes
const FREQ_BARS = 120;                                    // at most this many bars
function freqHist(rows, base, unit) {
    const w = state.data.window, iv = state.interval;
    let from = iv ? iv.from : w && w[0], to = iv ? iv.to : w && w[1];
    if (from == null) {
        if (!rows.length) return `<div class="sub">No ${unit}.</div>`;
        from = rows[0][0] * 60;
        to = (rows[rows.length - 1][0] + base) * 60;
    }
    const span = Math.max(1, (to - from) / 60), ok = SIZES.filter(s => s >= base && s % base === 0);
    const size = ok.find(s => span / s <= FREQ_BARS) || ok[ok.length - 1] || base;
    const k0 = Math.floor(from / 60 / size) * size, k1 = Math.floor((Math.ceil(to / 60) - 1) / size) * size, n = Math.max(1, (k1 - k0) / size + 1);
    const cnt = new Array(n).fill(0), fl = new Array(n).fill(0);
    for (const r of rows) {
        const i = Math.floor(r[0] / size) - k0 / size;
        if (i >= 0 && i < n) { cnt[i] += r[1]; fl[i] += r[5] || 0; }
    }
    const total = cnt.reduce((a, b) => a + b, 0);
    if (!total) return `<div class="sub">No ${unit} in this span.</div>`;
    const W = 900, H = 220, L = 52, R = 12, T = 14, B = 44, gw = (W - L - R) / n, top = niceMax(Math.max(...cnt));
    const y = v => T + (H - T - B) * (1 - v / top), bw = Math.max(1, gw * 0.82);
    let svg = [0, .5, 1].map(f => `<line x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}" class="grid"/>` +
        `<text x="${L - 6}" y="${y(top * f) + 4}" text-anchor="end" class="dim">${fTick(top * f)}</text>`).join("");
    svg += cnt.map((c, i) => {
        const x0 = L + i * gw, t = (k0 + i * size) * 60;
        const tip = `<b>${fTsTz(t)}</b> · ${fSize(size)}<br>${nf0.format(c)} ${unit}` + (fl[i] ? ` · <span style="color:#ef5350">${nf0.format(fl[i])} failed</span>` : "");
        return `<g data-tip="${esc(tip)}"><rect class="dcol" x="${x0}" y="${T}" width="${gw}" height="${H - T - B}"/>` +
            (c ? `<rect x="${x0 + (gw - bw) / 2}" y="${y(c)}" width="${bw}" height="${H - B - y(c)}" fill="${TONE.calls}" rx="1"/>` : "") +
            (fl[i] ? `<rect x="${x0 + (gw - bw) / 2}" y="${y(fl[i])}" width="${bw}" height="${H - B - y(fl[i])}" fill="#ef5350" rx="1"/>` : "") + `</g>`;
    }).join("");
    const step = Math.max(1, Math.ceil(n / 6));
    for (let i = 0; i < n; i += step) {
        const [d, tm] = fTsTz((k0 + i * size) * 60).split(" ");
        svg += `<text x="${L + i * gw}" y="${H - B + 15}" text-anchor="middle" class="dim">${d}</text>` +
               `<text x="${L + i * gw}" y="${H - B + 28}" text-anchor="middle" class="dim">${tm.slice(0, 5)}</text>`;
    }
    return `<div class="sub srcnote">When the ${unit} happened: ${nf0.format(total)} over ${iv ? "the time interval" : "the whole log"}, ` +
        `one bar per ${fSize(size)}${fl.some(Boolean) ? ", the failed ones in red" : ""}${state.tz !== "UTC" ? ` (times in ${esc(state.tz)})` : ""}.</div>` +
        `<svg class="durhist" viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(unit)} over time">${svg}</svg>`;
}

// dur: {bins, estimated} (see _durations in web/durations.py); marks: [[label, ms, color]], dashed lines; unit: what is counted;
// picked: the DUR_FACT values filtered to, the bars then pick a range of them (null: not clickable)
function durHist(dur, marks, unit, picked = null) {
    const bins = (dur && dur.bins) || [];
    if (!bins.length) return `<div class="sub">No timed ${unit}.</div>`;
    const W = 900, H = 280, L = 52, R = 12, T = 18, B = 40, w = (W - L - R) / bins.length;
    const total = bins.reduce((n, b) => n + b[2], 0), top = Math.max(...bins.map(b => b[2]));
    const y = n => T + (H - T - B) * (1 - n / top), every = Math.ceil(56 / w);
    const x = ms => {                                     // where a duration falls: its bin, then log-interpolated inside it
        const i = bins.findIndex(b => b[1] === null || ms < b[1]);
        if (i < 0) return W - R;
        const [lo, hi] = bins[i], f = lo > 0 && hi ? Math.log(ms / lo) / Math.log(hi / lo) : .5;
        return L + (i + Math.min(1, Math.max(0, f))) * w;
    };
    let svg = [0, .5, 1].map(f => `<line x1="${L}" x2="${W - R}" y1="${y(top * f)}" y2="${y(top * f)}" class="grid"/>` +
        `<text x="${L - 6}" y="${y(top * f) + 4}" text-anchor="end" class="dim">${nf0.format(top * f)}</text>`).join("");
    svg += bins.map(([lo, hi, n], i) => {
        const v = `${lo}-${hi === null ? "" : hi}`, on = picked && picked.includes(v);
        const tip = `<b>${hi === null ? `≥ ${fMs(lo)}` : `${fMs(lo)} – ${fMs(hi)}`}</b><br>${nf0.format(n)} ${unit} · ${fPct(total ? 100 * n / total : 0)}` +
            (picked ? durPickTip(unit) : "");
        return `<g data-tip="${esc(tip)}"${picked ? ` data-dur="${v}" data-di="${i}"` : ""}><rect class="dcol${on ? " on" : ""}" x="${L + i * w}" y="${T}" width="${w}" height="${H - T - B}"/>` +
            (n ? `<rect x="${L + i * w + 1}" y="${y(n)}" width="${Math.max(1, w - 2)}" height="${H - B - y(n)}" fill="${TONE.calls}" rx="1.5"` +
                (picked && picked.length && !on ? ` opacity=".35"` : "") + `/>` : "") + `</g>` +
            (i % every ? "" : `<text x="${L + i * w}" y="${H - B + 16}" text-anchor="middle" class="dim">${fMs(lo)}</text>`);
    }).join("");
    svg += marks.map(([k, ms, c], i) => {
        const at = x(ms), left = at > W - 140;           // near the right edge: the label goes on the line's left
        return `<line x1="${at}" x2="${at}" y1="${T - 4}" y2="${H - B}" stroke="${c}" stroke-width="1.5" stroke-dasharray="4 3"/>` +
            `<text x="${left ? at - 4 : at + 4}" y="${T + 6 + 16 * i}" text-anchor="${left ? "end" : "start"}" style="fill:${c}">${k} ${fMs(ms)}</text>`;
    }).join("");
    svg += `<text x="${(L + W - R) / 2}" y="${H - 6}" text-anchor="middle" class="dim">time per ${unit.replace(/s$/, "")} (log scale)</text>`;
    return `<div class="sub srcnote">How many ${unit} took how long, ${nf0.format(total)} in all: each bar is one span of durations, ` +
        `the spans growing evenly on a log scale so fast and slow ${unit} both show.` +
        (dur.estimated ? ` Counts are estimated from a sample of the ${unit}.` : "") +
        (dur.unfiltered ? ` Filtered on its durations: the bars count every ${unit.replace(/s$/, "")} of the selection, before the item filters, ` +
            `and the spans kept are highlighted.` : "") + `</div>` +
        `<svg class="durhist" viewBox="0 0 ${W} ${H}" role="img" aria-label="Call durations">${svg}</svg>` + durPicked(picked, unit);
}

// first / last seen, once the details have loaded: more widgets in the sheet
const spanFacts = d => !d.first ? "" : [["First seen", fStamp(d.first)], ["Last seen", fStamp(d.last)],
    ["Active in", `${nf0.format(d.active_minutes)} distinct minutes`]].map(([k, val]) =>
    `<div class="fact"><span class="k">${k}</span><span class="val">${esc(val)}</span></div>`).join("");

// what the Logged during tab says of the users and records its lines name
const loggedNote = grouped => `Users and records named in the lines logged while ${grouped ? "its operations" : "it"} ran (ORM calls, warnings and their tracebacks), ` +
    `each counted once per request: they tell which records a request worked on, and filtering by one keeps only those requests.`;
const loggedEmpty = grouped => `None of the lines logged while ${grouped ? "its operations" : "it"} ran name a user or a record. The ORM's <code>call model(ids).method()</code> lines need <code>--log-level=debug</code>.`;

function openDetail(by, name) {
    if (!state.data) return false;
    if (deltaOn()) return openDetailDelta(by, name);
    const r = detailRow(by, name);
    if (!r && !ffFind(by, name)) return false;                               // a filtered row stays reachable to change its filter
    pushForm();
    if (!restoringForm) {                                                    // a new visit: start collapsed again
        detailShown = {ops: DETAIL_CHUNK.ops, sources: DETAIL_CHUNK.sources};
        factShown = {};
    }
    form = {kind: "detail", by, name};
    const seq = ++detailSeq;
    raw.seq++;                                                               // occurrences of the previous form must not land here
    lastDetail = null;
    const grouped = by !== "operation", loading = `<div class="sub loading">Loading…</div>`, gone = `No ${GROUP_LABEL[by]} occurrence is left with the current filters.`;
    const sheet = `<div class="mhead"><span class="badge b-mixed">${GROUP_LABEL[by]}</span><b class="mname">${esc(name)}</b>${selButton()}</div>` +
        (by === "operation" && opHint(name) ? `<div class="sub hint">${opHint(name)}</div>` : "") +
        (r ? detailFacts(by, r) : `<div class="sub hint">${gone}</div>`) + `<div id="ovMore"></div>`;
    const tabs = [
        {id: "details", label: "Details behind the grouping", html: `<div id="factsSection">${loading}</div>`},
    ];
    tabs.push({id: "durations", label: "Histogram", html: `<div class="pane-card" id="freqSection">${loading}</div><div class="pane-card" id="durSection">${loading}</div>`});
    tabs.push({id: "failures", label: r && r.fails ? `Failures (${nf0.format(r.fails)})` : "Failures", html: `<div class="pane-card" id="failSection">${loading}</div>`});
    const cron = by === "operation" && name.startsWith("cron: ") && !state.data.imported && !SNAP;
    if (cron) tabs.push({id: "meanwhile", label: "Requests during runs", html: `<div class="pane-card" id="cronReqSection">${loading}</div>`});
    if (grouped) tabs.push({id: "ops", label: "Operations", html: `<div class="pane-card" id="opsSection">${loading}</div>`});
    const sqDuring = sqData().n > 0 && !state.data.imported && !SNAP;
    tabs.push({id: "sources", label: "Logged during", html: `<div class="pane-card" id="srcSection">${loading}</div>` +
        (sqDuring ? `<div class="pane-card" id="sqDuring">${loading}</div>` : "") + `<div id="loggedFacts">${loading}</div>`});
    if (!state.data.imported && !SNAP) tabs.push({id: "raw", label: "Raw log lines", html: rawSection()});
    showForm(DETAIL_TITLE[by], sheet, tabs, by);
    const owner = {by, name}, what = grouped ? GROUP_LABEL[by] : "operation name";
    if (state.data.imported) {                                               // no log behind it: only what the export kept
        $("#factsSection").innerHTML = factsSection(r && r.facts, what, null, null, null, r && {base: r.calls, unit: "calls", span: null});
        $("#loggedFacts").innerHTML = "";
        for (const id of ["#opsSection", "#srcSection"]) if ($(id)) $(id).innerHTML = `<div class="sub">An imported summary keeps no log lines.</div>`;
        $("#durSection").innerHTML = `<div class="sub">An imported summary keeps no call durations.</div>`;
        $("#freqSection").innerHTML = `<div class="sub">An imported summary keeps the timeline of the busiest operations only: see the main histogram.</div>`;
        $("#failSection").innerHTML = `<div class="sub">An imported summary keeps how many calls failed (${nf0.format((r && r.fails) || 0)}), not why.</div>`;
        return true;
    }
    const p = selectionParams();
    p.set("by", by);
    p.set("name", name);
    if (cron) loadCronRequests(seq, p);
    if (sqDuring) api("/api/op_slowq?" + p).then(sd => { if (seq === detailSeq) $("#sqDuring").innerHTML = sqDuringSection(sd, grouped); })
        .catch(e => { if (seq === detailSeq) $("#sqDuring").innerHTML = `<div class="sub err">Could not match the slow queries: ${esc(e.message)}</div>`; });
    api("/api/detail?" + p).then(d => {
        if (seq !== detailSeq) return;
        const sig = detailSig(d);
        $("#factsSection").innerHTML = factsSection(d.facts, what, owner, null, null, sig);
        $("#loggedFacts").innerHTML = `<div class="pane-card logged-card"><div class="pane-head"><b>Details in these lines</b></div>` +
            factsSection(d.logged_facts, what, owner, loggedNote(grouped), loggedEmpty(grouped), sig) + `</div>`;
        if (!d.found) {
            const msg = `<div class="sub">${ffFind(by, name) ? gone : `This ${GROUP_LABEL[by]} is not in the current selection any more.`}</div>`;
            for (const id of ["#opsSection", "#srcSection", "#freqSection", "#durSection", "#failSection", "#rawOcc"]) if ($(id)) $(id).innerHTML = msg;
            return;
        }
        lastDetail = {by, name, r, d};
        const facts = $("#mSheet .facts");
        if (facts) facts.insertAdjacentHTML("beforeend", spanFacts(d));
        $("#freqSection").innerHTML = d.timeline ? freqHist(d.timeline.rows, d.timeline.base, "calls") : `<div class="sub">No timeline in this export.</div>`;
        $("#durSection").innerHTML = durationsSection(d, r);
        $("#failSection").innerHTML = failuresSection(d.failures, d.calls);
        if (grouped) { $("#opsSection").innerHTML = opsSection(d); setTabLabel("ops", `Operations (${nf0.format(d.top_ops.length)})`); }
        $("#srcSection").innerHTML = sourcesSection(d, grouped);
        if (d.sources.total) setTabLabel("sources", `Logged during (${nf0.format(d.sources.total)})`);
        if (!SNAP) loadRawLines("/api/op_lines?" + p, r ? r.calls : 0, true, {by, name});
    }).catch(e => {                                                          // say so in every pane still waiting
        if (seq !== detailSeq) return;
        const msg = `<div class="sub err">Could not load the details: ${esc(e.message)}</div>`;
        for (const id of ["#factsSection", "#loggedFacts", "#freqSection", "#durSection", "#failSection", "#opsSection", "#srcSection", "#rawOcc"]) {
            const el = $(id);
            if (el && el.querySelector(".loading")) el.innerHTML = msg;
        }
    });
    return true;
}

// a cron operation's form: the requests that ran while it ran (any overlap, to the second), their average and
// how long they took, beside the average of every request of the selection
function loadCronRequests(seq, p) {
    api("/api/cron_requests?" + p).then(c => {
        if (seq !== detailSeq) return;
        const s = view().stats, all = s.requests ? 1000 * s.request_s / s.requests : null;
        const avg = c.avg_ms === null ? "none" : fMs(c.avg_ms);
        const facts = $("#mSheet .facts");
        if (facts) facts.insertAdjacentHTML("beforeend", `<div class="fact" data-tip="${esc(
            "The average time of the requests that ran while this cron job ran (their spans overlap one of its runs)" +
            (all === null ? "." : `, against ${fMs(all)} for every request of the selection.`))}">` +
            `<span class="k">Avg request during runs</span><span class="val">${esc(avg)}</span></div>`);
        setTabLabel("meanwhile", `Requests during runs (${nf0.format(c.requests)})`);
        $("#cronReqSection").innerHTML = `<div class="sub srcnote">${plural(c.requests, "request")} ran while one of its ` +
            `${plural(c.runs, "run")} ran (a request counts when its span, its end less its duration, overlaps a run's, ` +
            `to the second): ${avg} on average` + (all === null ? "" : `, against ${fMs(all)} for every request of the selection`) + `.</div>` +
            durHist(c.durations, [["avg", c.avg_ms, TONE.avg_ms], ["all requests", all, "#9aa4b2"]].filter(m => m[1] !== null), "requests");
    }).catch(e => {
        if (seq === detailSeq) $("#cronReqSection").innerHTML = `<div class="sub err">Could not find its requests: ${esc(e.message)}</div>`;
    });
}
