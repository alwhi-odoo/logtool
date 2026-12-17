"use strict";

/* Live mode: one log file of the machine logtool runs on, watched as Odoo writes it (its --logfile). Every
 * LIVE_POLL_MS the server reads what was appended; when something was, the page analyzes again, so the histogram,
 * the tables and the errors follow, quietly (no busy indicator). Instead of a time interval, a window: the last
 * minute, 10 minutes or hour by the clock (Odoo logs in UTC, as the browser's clock counts), moved on at every look
 * even when nothing was logged; or all of it. A window is also the chart's focus: the histogram shows only those
 * minutes, up to now. While a Raw log lines tab is shown the updates pause (the lines picked stay as they were found),
 * and they catch up as soon as it is left (liveWake).
 * One of the page's scripts: templates/index.html lists them in load order (see ARCHITECTURE.md). */
const LIVE_POLL_MS = 2000;
const live = {id: null, timer: null, span: 0, busy: false, paused: false};   // span: the window, in seconds (0: the whole file)
const LIVE_SPANS = [[0, "All"], [60, "1 min"], [600, "10 min"], [3600, "1 h"]];
const liveFile = () => SNAP ? null : (state.files || []).find(f => f.live);    // an Export HTML page is never live
const isLive = () => !!liveFile();

async function startLive() {
    const path = prompt("Path of the log file to watch, on the machine logtool runs on (the --logfile Odoo writes):",
                        store.get("livePath", ""));
    if (!path || !path.trim()) return;
    try {
        await api("/api/live", {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify({path: path.trim()})});
        store.set("livePath", path.trim());
        await refresh();
    } catch (e) {
        setNotice("Live mode: " + e.message, true);
    }
}

// stop watching: the file stays loaded as it is now, and a time interval can be picked again
async function stopLive() {
    const f = liveFile();
    if (!f) return;
    try { await api("/api/live/" + f.id, {method: "DELETE"}); } catch (e) { setNotice("Live mode: " + e.message, true); }
    await refresh().catch(e => setNotice("Could not reach the server: " + e.message, true));
}

// a Raw log lines tab on screen: live updates wait (see livePoll)
const rawShown = () => !$("#modal").hidden && !!$("#rawOcc") && !$("#rawOcc").closest("[hidden]");

function livePoll(delay = LIVE_POLL_MS) {
    clearTimeout(live.timer);
    live.timer = setTimeout(async () => {
        const id = live.id;
        if (!id) return;
        if (live.paused !== rawShown()) { live.paused = rawShown(); renderLive(); }
        if (live.paused) return livePoll();
        live.busy = true;
        try {
            const j = await api("/api/live/" + id, {method: "POST"});
            j.changed = j.changed || j.gen !== live.gen;          // read again by another tab's look: behind too
            live.gen = j.gen;
            if (j.changed && id === live.id) {
                workersCache = {};                    // what the forms fetched on their own belongs to the file as it was
                cronDaysCache = {};
                ipKey = ipData = null;
            }
            if ((j.changed || live.span) && id === live.id) {   // a window moves on with the clock, logged in or not
                liveInterval();
                await analyzeNow(true);
            }
        } catch (e) {
            setNotice("Live mode: " + e.message, true);
        }
        live.busy = false;
        if (id === live.id) livePoll();
    }, delay);
}

// a form's tab changed or it closed: off the raw lines, catch up now rather than at the next look
function liveWake() {
    if (live.id && live.paused && !live.busy && !rawShown()) livePoll(0);
}

// the window as a time interval: the last `span` seconds by the clock, to a minute past now (the server cuts it to the
// log, so the lines appended meanwhile are in it too; one after the newest line is kept, empty)
function liveInterval() {
    const w = state.data && state.data.window, now = Math.floor(Date.now() / 1000);
    state.interval = live.span && w ? {from: Math.max(w[0], now - live.span), to: now + 60} : null;
    state.anchor = null;
    // the chart shows only the window, up to now (its last chart stays until the new one arrives: no flicker)
    state.focus = live.span && w ? {from: now - live.span, to: now + 1, two: false} : null;
    if (!state.focus) state.focusHist = null;
}

function setLiveSpan(span) {
    live.span = span;
    state.focusHist = null;                           // another span: the chart is cut to it at once
    state.histSize = "auto";
    liveInterval();
    renderLive();
    analyzeNow();
}

// the Live log button (only while nothing is loaded), the live tag, and the polling (also after the page is reloaded)
function renderLive() {
    const f = liveFile();
    if ((f && f.id) !== live.id) {
        live.id = f ? f.id : null;
        live.span = 0;
        if (f) livePoll(); else clearTimeout(live.timer);
    }
    $("#liveBtn").hidden = !!SNAP || !!(state.files && state.files.length);
    $("#liveTag").hidden = !f;
    $("#liveName").textContent = f ? f.name : "";
    $("#livePaused").hidden = !live.paused;
    const seg = $("#liveSpan");
    seg.hidden = !f;
    if (f) seg.innerHTML = LIVE_SPANS.map(([s, label]) =>
        `<button class="btn ghost${s === live.span ? " on" : ""}" data-live-span="${s}">${label}</button>`).join("");
    $("#addBtn").hidden = $("#importBtn").hidden = !!f;           // one watched file: nothing added to it
}
