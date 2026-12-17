"use strict";

/* The filter row: files, databases (and the box that searches them), the time interval, the histogram's timezone,
 * the notice line, the database to read (only_db).
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */

/* ---------------------------------------------------------------------- *
 * selection: files, databases, time interval
 * ---------------------------------------------------------------------- */
let selTimer = null;
function reselect() {                             // instant feedback, results follow
    state.anchor = null;                          // a half-picked range belonged to the old selection
    renderFiles();
    renderDbs();
    analyzeSeq++;                                 // what is in flight answers the old selection: drop it when it lands
    clearTimeout(selTimer);
    selTimer = setTimeout(analyzeNow, 250);
}

function toggleFile(id) {
    if (state.excludedFiles.has(id)) state.excludedFiles.delete(id);
    else if (state.files.length - state.excludedFiles.size > 1) state.excludedFiles.add(id);   // keep one
    else return;
    reselect();
}

function toggleDb(name) {
    if (!state.data || SNAP) return;
    const names = state.data.databases.map(d => d[0]);
    if (state.excluded.has(name)) state.excluded.delete(name);
    else if (names.filter(n => !state.excluded.has(n)).length > 1) state.excluded.add(name);   // keep one
    else return;
    reselect();
}

// timestamps are shown and typed exactly like the log lines: YYYY-MM-DD HH:MM:SS
const fTs = sec => new Date(sec * 1000).toISOString().slice(0, 19).replace("T", " ");
const TS_RE = /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])[ T]([01]\d|2[0-3]):([0-5]\d)(?::([0-5]\d))?(?:[.,]\d+)?$/;
function parseTs(v) {
    const m = TS_RE.exec(v.trim());
    if (!m) return NaN;
    const sec = Date.UTC(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +(m[6] || 0)) / 1000;
    return fTs(sec).slice(0, 10) === `${m[1]}-${m[2]}-${m[3]}` ? sec : NaN;      // 2026-02-31 would roll over to March
}

/* ---------------------------------------------------------------------- *
 * histogram timezone: display only. Logs are parsed and filtered in UTC
 * everywhere else on the page (time interval inputs, stats, log lines);
 * only the histogram's bar labels and tooltip switch to this timezone.
 * ---------------------------------------------------------------------- */
const LOCAL_TZ = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (e) { return "UTC"; } })();
const TZ_LIST = (() => {
    try { return Intl.supportedValuesOf("timeZone"); } catch (e) {
        return ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "America/Sao_Paulo",
            "Europe/London", "Europe/Paris", "Europe/Brussels", "Europe/Berlin", "Europe/Moscow", "Africa/Cairo",
            "Asia/Dubai", "Asia/Kolkata", "Asia/Shanghai", "Asia/Tokyo", "Asia/Singapore", "Australia/Sydney", "Pacific/Auckland"];
    }
})();
// same YYYY-MM-DD HH:MM:SS shape as fTs, but rendered in state.tz instead of UTC
function fTsTz(sec) {
    if (state.tz === "UTC") return fTs(sec);
    try {
        const parts = new Intl.DateTimeFormat("en-US", {
            timeZone: state.tz, hour12: false,
            year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
        }).formatToParts(new Date(sec * 1000));
        const get = t => parts.find(p => p.type === t).value;
        return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
    } catch (e) {
        return fTs(sec);
    }
}

function renderTzUi() {
    const sel = $("#tzSelect");
    if (!sel.options.length) {
        const opts = ["UTC"];
        if (LOCAL_TZ !== "UTC") opts.push(LOCAL_TZ);
        for (const z of TZ_LIST) if (!opts.includes(z)) opts.push(z);
        sel.innerHTML = opts.map(z => `<option value="${esc(z)}">${esc(z === "UTC" ? "UTC (log time)" : z === LOCAL_TZ ? `${z} (your browser)` : z)}</option>`).join("");
    }
    sel.value = state.tz;
    const tag = $("#tzTag");
    tag.hidden = state.tz === "UTC";
    tag.textContent = `histogram tz · ${state.tz}`;
}

let intervalTimer = null;
function setInterval_(from, to) {                 // to exclusive; null / whole window clears
    if (from != null && isLive()) return;         // live: the whole file, as it grows
    const w = state.data && state.data.window;
    state.interval = (from == null || (w && from <= w[0] && to >= w[1])) ? null : {from, to};
    if (!state.interval) {                        // no A: nothing to compare B with
        state.anchor = null;
        if (state.focus && state.focus.two) clearFocus();
        state.cmp = state.cmpData = null;
        state.cmpArm = false;
    } else if (state.cmp) {                       // a new A: B stays, the earlier of the two is A
        state.cmpData = null;
        orderAB();
        if (state.focus && state.focus.two) setFocus(focusTarget());
    }
    renderTime();
    if (state.data && !state.hidden.hist) renderHist();   // show the selection at once; the numbers follow
    // scrubbing across several bars in a row should only ask the server for the last one, not every one
    analyzeSeq++;                                 // what is in flight answers the old interval: drop it when it lands
    clearTimeout(intervalTimer);
    intervalTimer = setTimeout(analyzeNow, 150);
}

function applyTimeInputs() {
    const f = parseTs($("#tFrom").value), t = parseTs($("#tTo").value);
    if (Number.isNaN(f) || Number.isNaN(t)) return timeError("Use the log format: YYYY-MM-DD HH:MM:SS");
    if (t < f) return timeError("The end is before the start.");
    state.anchor = null;
    setInterval_(f, t + 1);                       // the "To" second is inclusive
}

/* ---------------------------------------------------------------------- *
 * rendering: filter row
 * ---------------------------------------------------------------------- */
function setNotice(msg, err) {
    const n = $("#notice");
    n.hidden = !msg;
    n.textContent = msg;
    n.classList.toggle("err", !!err);
}

const resetDropText = () => {
    const none = !state.files.length && !SNAP;
    $("#dropText").textContent = none
        ? "Drop Odoo log files here (plain, .gz, .bz2), or a summary exported earlier (.json), or click to choose them"
        : "Drop more logs here, or click to choose them";
    $("#drop").classList.toggle("empty", none);                            // a big target while there is nothing else to see
    document.documentElement.classList.toggle("nothing-loaded", none);     // ... and the patterned page background
};

function renderFiles() {
    $("#chips").innerHTML = state.files.map(f => {
        const off = state.excludedFiles.has(f.id), isSummary = f.kind === "summary";
        return `<span class="pill${off ? " off" : ""}${f.problem ? " bad" : ""}${isSummary ? " summary" : ""}">` +
            `<button class="pname" data-file="${f.id}" title="${esc(f.name)}${f.problem ? " - " + esc(f.problem) : isSummary ? " - imported summary (read-only)" : ""} - click to ${off ? "include in" : "exclude from"} the analysis">${esc(f.name)}</button>` +
            `<span class="pn">${isSummary ? "import" : fBytes(f.size)}</span>` +
            `<button class="px" data-unload="${f.id}" title="Unload this file" aria-label="Unload ${esc(f.name)}">×</button></span>`;
    }).join("");
    resetDropText();
}

// Export text holds one database and the lines without one (see export_text in web/export_text.py)
const TXT_TIP = "Downloads the current selection as a plain-text report: the requests histogram, every operation with " +
    "its calls, average time and the details behind it, then each occurrence's log line with the 3 lines before and after it, oldest first. " +
    "Its raw lines are the selected database's own: lines of other databases and lines without one are never in it.";
function renderExportTxt() {
    const b = $("#exportTxtBtn"), dbs = state.data ? state.data.databases : [];
    b.hidden = !state.data || state.data.imported;
    const many = dbs.filter(d => d[0] !== "-" && !state.excluded.has(d[0])).length > 1;
    b.disabled = many;
    b.dataset.tip = many ? "Export text holds one database (and the lines without one): select only one database to export." : TXT_TIP + cmpExportNote("text");
}

function renderDbs() {
    renderExportTxt();
    if (!SNAP) renderOnlyDb();
    const box = $("#dbs"), dbs = state.data ? state.data.databases : [];
    if (!dbs.length) {
        box.innerHTML = `<span class="sub">${state.data && state.data.imported ? "Not saved in an imported summary."
            : state.files.length ? "No database names found in the log headers." : "Load a log file to see its databases."}</span>`;
        $("#dbSub").textContent = "";
        return;
    }
    const q = dbQuery(), hits = q ? dbs.filter(([n]) => dbLabel(n).toLowerCase().includes(q)) : dbs;
    box.innerHTML = (hits.length ? "" : `<span class="sub">No database matches “${esc(q)}”.</span>`) + hits.map(([n, c]) => {
        const off = state.excluded.has(n);
        return `<span class="pill${off ? " off" : ""}"><button class="pname" data-db="${esc(n)}" ` +
            `title="${esc(n === "-" ? "Log lines that carry no database name" : n)} · ${nf0.format(c)} log lines${SNAP ? "" : ` - click to ${off ? "include" : "exclude"}`}">${esc(dbLabel(n))}</button>` +
            `<span class="pn">${fCompact(c)}</span></span>`;
    }).join("");
    $("#dbSub").textContent = `${dbs.filter(d => !state.excluded.has(d[0])).length} of ${dbs.length} selected` +
        (q ? ` · ${hits.length} matching` : "") + (onlyDb ? ` · only ${onlyDb} read` : "");
}

// what the box searches the database pills for: what is typed in it, not the database it reads (onlyDb) shown there
const dbQuery = () => { const v = $("#onlyDb").value.trim(); return v === onlyDb ? "" : v.toLowerCase(); };

/* ---------------------------------------------------------------------- *
 * only read one database: the server skips every other database's lines while parsing
 * ---------------------------------------------------------------------- */
let onlyDb = "";                                  // what the server reads ("" = every database)

// One box: before any log is loaded, the database to read (set on Enter or leaving the box); once logs are loaded,
// a search of the database pills as you type, Enter reading only the database typed (the logs are read again)
let onlyDbShown = null;                           // the onlyDb last written into the box: a search typed there stays
function renderOnlyDb() {
    const inp = $("#onlyDb"), loaded = state.files.some(f => f.kind !== "summary");
    if (onlyDbShown !== onlyDb || (!loaded && document.activeElement !== inp)) { inp.value = onlyDb; onlyDbShown = onlyDb; }
    inp.classList.toggle("on", !!onlyDb);
    inp.placeholder = loaded ? "search databases…" : "every database";
    $("#onlyDbClear").hidden = !onlyDb;
    $("#onlyDbLabel").dataset.tip = inp.dataset.tip = loaded
        ? "<b>Search the databases</b><br>Shows only the databases whose name holds what you type. Press <b>Enter</b> to read only the database typed: the loaded logs are read again, every other database's lines skipped."
        : "<b>Only read one database</b><br>Set it before adding big logs that hold many databases: the lines of every other database (and their tracebacks) are skipped as soon as their header is read, so loading is faster and uses less memory. Lines without a database are always read.";
}

async function setOnlyDb(name) {
    name = name.trim();
    if (name === onlyDb) return renderOnlyDb();
    if (state.files.some(f => f.kind !== "summary") &&
        !confirm(`Read the loaded logs again, ${name ? "keeping only database " + name : "with every database"}?`)) return renderOnlyDb();
    busy("onlydb", "Changing the database…");
    try {
        const j = await api("/api/only_db", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({db: name})});
        onlyDb = j.db || "";
        if (j.changed) {                           // the loaded logs are parsed again: nothing of the old selection holds
            analyzeSeq++;
            clearTimeout(selTimer);
            clearTimeout(intervalTimer);
            Object.assign(state, {data: null, dbInit: false, interval: null, anchor: null, rowsAll: null, rowsKey: null, focus: null, focusHist: null,
                cmp: null, cmpData: null, cmpRows: null, cmpRowsKey: null, cmpArm: false});
            state.excluded.clear();
            focusSeq++;
            busy("focus");
            renderOnlyDb();
            await refresh();
        }
    } catch (e) {
        setNotice("Could not set the database: " + e.message, true);
    } finally {
        busy("onlydb");
        renderOnlyDb();
    }
}

function timeError(msg) {
    setNotice(msg, true);
}

function renderTime() {
    renderTzUi();
    if (state.data && state.data.hist) renderHistTools();         // the focus button follows the interval
    const d = state.data, w = d && d.window, iv = state.interval;
    $("#clearHist").hidden = !iv || isLive();                    // live: the window buttons instead
    const top = $("#topInterval");
    top.hidden = !w || isLive();                                   // live: no time interval
    if (!w) return;
    const a = iv ? iv.from : w[0], b = iv ? iv.to : w[1];
    $("#tFrom").value = fTs(a);
    $("#tTo").value = fTs(b - 1);
    const tag = $("#ivTag");
    tag.textContent = iv ? `filtered · ${fDur(b - a)} of ${fDur(w[1] - w[0])}` : `whole selection · ${fDur(w[1] - w[0])}`;
    tag.classList.toggle("on", !!iv);
    $("#clearTop").hidden = !iv;
    renderCmpTop();
}
