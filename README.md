# AI Disclaimer: 
The project was fully implemented by Claude Code. All documentation beyond this paragraph is AI generated. 

# logtool

[![tests](https://github.com/alwhi-odoo/logtool/actions/workflows/tests.yml/badge.svg)](https://github.com/alwhi-odoo/logtool/actions/workflows/tests.yml)
![Python 3.10+](https://img.shields.io/badge/python-3.10%2B-blue)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

Where does an Odoo server's time go? Load one or more Odoo server logs and see SQL, Python and total time per
operation, per app and per type, a requests-over-time histogram, and the most common warnings and errors.
Everything runs on your machine: the logs never leave it.

![logtool's main page: files and databases, general statistics and the requests-over-time histogram](img/img_1.png)

* **Operations, apps and types.** Every request is grouped into an operation (`call_kw sale.order.action_confirm`,
  `/shop/<*>`, `cron: Mail: Email Queue Manager`), the Odoo app that owns it, and the kind of work (`ui.read`,
  `api.write`, `report`, `assets`, ...). Cron jobs, automation rules, module loading and server shutdowns join the same tables.
  A cron run whose worker was killed at its time limit (`WorkerCron (1234) timeout after 900s`) logs no end line;
  it still counts, from its `starting` line to the kill, with status `killed (timeout)`, also when the two lines are
  in different log files (a daily rotation in between).
* **Time split.** Odoo's access lines end with `<queries> <sql seconds> <other seconds>`, so every request's time
  splits into SQL and Python for free.
* **Histogram.** Requests and time over the whole log or any interval, down to 1-minute buckets.
* **Warnings and errors.** Grouped by message template, traced back to the request and the client they were
  logged during.
* **Failures.** Every operation's failed calls and their share of its calls: an HTTP 5xx, a 4xx other than 404, an
  ERROR logged while it ran, or a cron / automation run that failed or was killed. Odoo answers a failed RPC call
  (a `UserError`, an `AccessError`) with HTTP 200, so the ERROR it logs is what finds most of them.
* **Workers and server events.** How busy the server's workers were (on average, and the most calls in flight
  at once, against how many workers there are), one row per worker slot over time, and the server's own events
  (restarts, registry loads, workers killed or recycled), listed and marked on the histogram. For the whole server.
* **Slow-query logs.** PostgreSQL's `pg_slow_queries.log` loads like any log, alone or beside the Odoo logs: its
  queries are grouped by shape and by the tables they read or write, and matched by time to the requests and jobs
  that ran meanwhile ([Slow-query logs](#slow-query-logs)).
* **Compare mode.** Pick a second time interval and every statistic, table and form shows the change from the first
  to the second, as a value (`+120`) or a percentage (`+35%`) ([Comparing two intervals](#comparing-two-intervals)).
* **Live log mode.** Point logtool at the log file a running Odoo writes to, and the page follows it as it grows,
  every 2 seconds, with a window of the last minute, 10 minutes or hour ([Live log](#live-log)).
* **Details behind each row.** Client IPs, sessions, URLs, users and records that grouping collapsed. Click a value
  to filter by it.
* **A filter language.** The whole page state as one Odoo-style domain ([FILTERS.md](FILTERS.md)).
* **A shareable export.** A JSON summary without database names, file names or raw lines, with clients and logins
  pseudonymized.
* **Big logs.** Multi-GB logs are parsed in parallel and cached, and one database can be read on its own.

## Install

Python 3.10 or newer, on Linux.

The quickest way is the single-file build attached to every
[release](https://github.com/alwhi-odoo/logtool/releases/latest). It needs nothing but `python3`:

```bash
curl -LO https://github.com/alwhi-odoo/logtool/releases/latest/download/logtool.pyz
chmod +x logtool.pyz
./logtool.pyz                          # same options as `logtool`; logtool-report.pyz is the report command
```

On its first run it unpacks itself into `~/.shiv` (set `SHIV_ROOT` to put it elsewhere); later runs start straight
away. To have the commands on your `PATH` and upgrade them in place, install it instead:

```bash
git clone https://github.com/alwhi-odoo/logtool.git
cd logtool
./install.sh
```

`install.sh` puts logtool in its own virtualenv (`~/.local/share/logtool`) and links the `logtool` and
`logtool-report` commands into `~/.local/bin`, so they run from any directory. If that directory is not on your
`PATH` yet, it is added to `~/.bashrc` / `~/.zshrc`: open a new terminal afterwards. Run it again to upgrade.
`./install.sh --uninstall` removes everything it added. It also installs a release archive or wheel:
`./install.sh logtool-1.4.0-py3-none-any.whl`, both attached to each release.

Or with pip, in a virtualenv of your own (the commands then work while it is activated):

```bash
python3 -m venv ~/.venvs/logtool && . ~/.venvs/logtool/bin/activate
pip install git+https://github.com/alwhi-odoo/logtool.git     # or, from a clone: pip install .
```

While the repository is private, cloning or installing from it needs a GitHub account with access to it.

## Run

```bash
logtool                                # http://127.0.0.1:5000, then drag log files onto the page
logtool odoo.log other.log.gz          # or preload some (plain, .gz and .bz2)
logtool odoo.log pg_slow_queries.log   # with PostgreSQL's slow-query log (see "Slow-query logs")
logtool --db mydb big.log              # read only database mydb's lines (see "Only read database")
logtool --port 8080 --no-browser       # another port; do not open a browser tab
python -m logtool                      # same as logtool
```

The same analysis as a text report, without a browser:

```bash
logtool-report odoo.log --top 40
logtool-report odoo.log --since 2026-09-14T13:00 --until 2026-09-14T21:00
logtool-report odoo.log --only-db mydb --csv out.csv --json out.json
logtool-report - < odoo.log            # read stdin
```

`logtool-report --help` lists every option.

Odoo writes the timing triplet on its access lines by default (werkzeug lines up to 19.0, `odoo.http.server`
lines from 19.4). Lines logged at DEBUG level (`--log-level=debug`) add the ORM call trace that the *Logged
during* views use.

## Only read database

A log of a multi-database server holds every database's lines. Type a database in the Databases box's *Filter on db*
(or start with `logtool --db NAME`) **before** loading the logs. Every other database's lines, tracebacks included,
are then skipped as soon as their header is read, so a big log loads faster and takes less memory. Lines without
a database (`?` / `None`, server start-up and the like) are always read. Changing it reads the loaded logs again.
Reset clears it.

Once logs are loaded, the same box searches the databases: only the pills whose name holds what you type are shown
(clicking them still includes or excludes them). Press Enter to read only the database typed: the loaded logs are
read again. `logtool-report --only-db NAME` does the same for the text report.

## Live log

Start Odoo with `--logfile=/path/to/odoo.log`, then click **Live log** in the header before loading anything and give
that path. logtool reads the file where it is (no copy) and every 2 seconds reads what Odoo appended: the
statistics, the histogram, the tables and the errors follow, without the busy indicator. A line still being written waits for the next look; a
file that shrinks (rotated, truncated) is read again from its start. Instead of a time interval, the histogram's
**All · 1 min · 10 min · 1 h** buttons pick a window: the last minute, 10 minutes or hour by the clock (Odoo logs in
UTC), moved on every 2 seconds whether or not anything was logged; when nothing was, the window is empty. Every panel
follows it, as it would a time interval, and the histogram shows only it (focused, up to now, not shaded). While a
*Raw log lines* tab is open the updates pause, so the occurrences and lines picked stay put (the header says so); they
catch up as soon as you leave it. No comparison can be picked
while live, and no other file added. **Stop** (next to the file name in the header) keeps the file loaded as it was
last read, as an ordinary file. Only a browser on the machine logtool runs on can start it, as it reads a file
there.

## How it filters

`file -> database -> time interval`. Click a file or database to include or exclude it. In the filter editor the
databases are written as those kept (`["database", "in", [...]]`), however many are left out. Click two histogram bars
(or one bar twice), or type timestamps, to select a time interval. The first click only marks where it starts.

On top of that, *item filters* narrow single items. In the details behind an operation, app, type or warning (see
below), click values such as a client IP, a URL or a user id to keep only the occurrences that carry them. Several
values of one detail combine with OR, different details with AND. The logs are re-read with the filter (about a
second per 15 MB), and it applies everywhere: histogram, tables, statistics, raw lines and exports. Filtered rows
are marked *filtered*. The top bar's *item filters* button opens a table of them all, to clear one value, one
detail or everything. The histogram's key lists them too.

To follow one client through the whole report, click its row in the list the *Filter by IP* statistic opens, or
*only this IP* next to an address in a *client IP* table. The statistic says how many client IPs the selection has
and what the average one did; its *List* button opens every IP (the busiest 500, searchable by IP or login) with its
requests, their request time and average, how long it was active (first to last request) and the accounts that
logged in from it (a column shown only when the log holds a login: the access lines do not name the user). The
report then shows only that client's requests and the warnings and errors logged during them, with no cron jobs and
no warnings logged outside a request. While this filter is on, the top bar shows a *Client IP: …* button. Click it to
show every client again (or click its *Filter by IP* row again: the list keeps every IP, the one picked marked).

Whenever a filter is on (a time interval, item filters, custom conditions, a client IP, the kills or slow queries
narrowed), the *Filter editor* statistic says **Filter active**. Picking files or databases is not a filter.

Every table sorts by a column: click its header (numbers biggest first, text A to Z), again for the other way.

The whole page state can also be read and written as one Odoo-style domain: *General Info → Filter editor*.
Besides the filters above, it takes any condition on requests, jobs and warnings (`["http_status", ">=", 500]`,
`["duration", ">", 2]`, `["level", "=", "ERROR"]`, ...) and every view setting: the histogram's items, series,
bucket size, fit, focus and timezone, the table's grouping, search, sort and columns, the errors table's level and
search, and the collapsed panels. [FILTERS.md](FILTERS.md) documents the language.

## Histogram

*Chart items & series* lists what the chart plots: **total** (everything selected) plus one item per search term
(type it in the popup and press Enter), right-clicked table row or right-clicked warning / error. Each item has
one checkbox per series, as bars and as lines: average ms and total ms (all, Python, SQL), requests and failed
calls (a warning / error only has occurrences). New items start with bars of requests and a line of the average ms (a warning /
error: bars only). Total steps aside while other items are shown and comes back when they are removed. The key
above the chart names every series shown.

*Focus interval* shows only the selected time interval, cut out of the timeline, at a finer resolution than the
whole log allows: down to 1-minute buckets for a focus of up to a day (5 minutes up to five days), however long the
log is. *Clear focus* shows the whole timeline again. *Fit all buckets* / *Scroll buckets* switches between
squeezing every bucket into the panel and keeping bars readable with a horizontal scroll. The timezone menu
relabels the histogram only; everything else stays in the log's own clock.

## Comparing two intervals

With a time interval selected (A), select a second one (B) to compare with it: shift + click two histogram bars (or
one twice), click *Compare…* and then two bars, or type it in the top bar's *B* boxes. The earlier of the two is
always A. B is shaded orange on the histogram. Every other filter (files, databases, item filters, the filter
editor) applies to both.

The statistics, the tables and the forms then show the change from A to B. The **Δ value | Δ %** toggle in the
top bar picks how: B's number minus A's (`+120`), or how much that is of A's (`+35%`). Hover a number to see A's and
B's values and both measures. Each number is computed in its own interval: totals (total s, SQL s, Python s,
calls, 5xx) are that interval's sums and are not scaled to the intervals' lengths, averages and shares (avg ms,
p95, % tot, qry/call, ms/qry) are that interval's own. A share changes in points (`+1.2 pp`). The colors stay those
of the table: calls blue, avg ms yellow, % tot from green to red (B's share).

* **Tables.** Clicking a column header sorts by its change, the biggest increase first; click again for the biggest
  decrease. An operation, app, type, warning or slow query found in only one interval is marked *new* or *gone*
  (under Δ %, a new one counts as the biggest increase and a gone one as −100%). Each interval sends its busiest
  5,000 operations (and 60 warnings): a row missing from a side whose list was cut there is marked *?*, its change
  unknown. The footer has the totals of A, of B and their change, and the same three rows for the selected items.
* **Forms.** An item's form shows the change in its numbers, the count of each value of its details in A and B,
  the lines logged during it and its operations, the biggest change first. Its *Histogram* overlays how long the
  calls took in A and in B, each as a share of its own calls. Its *Raw log lines* are A's or B's (a switch).
* **Focus A and B** shows the two intervals side by side at the finer bucket sizes, the time between them cut out
  and marked (`⋯ 1 h 10 m later ⋯`).
* **Exports.** Export HTML carries the comparison. Export summary and Export text hold one interval: A.
* In the filter editor, B is the `compare` term (FILTERS.md).

*Clear B*, next to B in the top bar, stops comparing. *Clear* (next to A) and the histogram's *Clear interval* clear
both.

## Workers and server events

This part is **experimental**: it is inferred from what the log happens to say, which differs between Odoo versions
and hostings, so an event can be missed or misread. Its form says so; check the raw log lines before drawing
conclusions.

Workers are shared by every database of a server: a database waits when another one keeps them busy. So these
count **the whole server**: every database of the selected files, whatever the Databases selection and the
filters keep. The time interval applies.

* **Peak, busy workers and worker count** (in the exports, no longer a statistic of the page): the most HTTP calls in
  flight at one time (from every call's start, its end less its duration, and end), the average number of busy
  HTTP workers (their busy time ÷ the span), and how many HTTP workers there are: the most worker processes that
  ended a call in one minute (a threaded server runs every call in one process, so it has no such count). Cron
  workers do not count; a call in flight across the border of two parsed chunks can be missed there.
* **Server events**: `server start` (HTTP service running), `registry loaded`, `worker killed` (its time limit,
  memory limit or CPU limit, or on Odoo.sh a signal from its supervisor, most often the memory limit), `worker recycled` (max requests or, for a cron worker, max age reached) and
  `stack dump`. Odoo dumps every thread's stack on SIGQUIT (`odoo.tools.misc`), often just before a forced
  restart: each worker's dump is an event saying what it was running (the URL, the user, the SQL and Python
  seconds so far) or that it was idle, with the deepest frames of Odoo's code. The Workers panel marks it ◆ on the
  worker's row and hatches the request it was running back to when it started: *why was the server restarted*
  often reads off these rows. The **Server events** statistic of *General Info* counts them; its *List* button opens a form whose *Events* tab lists one row per kind
  of event, and one for the requests stalled: how many, the workers and databases, the first and the last. Click a
  row for the kind's form: those numbers and a table of every event of the kind (for the requests stalled, every
  span). *Chart items & series* chooses which kinds the histogram marks (none by
  default), and hovering a bar lists its events. Click an event in a kind's form (or a ✕ / ◆ in the workers' chart, or a selected
  event's chip) to open its form: the message, what the worker was doing, and the raw log lines around it.
  Odoo's own memory limit is logged once the worker's request ended (the worker then exits): the Workers chart
  draws no stuck request before it. A worker killed at a limit Odoo logs at INFO (CPU time, memory) also counts as an ERROR among the warnings and
  errors, like the timeouts and Odoo.sh kills that are logged as errors already. Right-click events to select them,
  as many as you like (right-click again to deselect, or *Select* in the form): both charts mark them, the workers' chart lists them, and the filter editor writes them as
  `["event", "in", [[time, kind, worker], ...]]`. Selecting never changes the time interval: *Zoom to selected* (in
  the workers' chart) sets it to the selected events ±5 minutes; *Deselect all*, or ✕ on one, clears them.
* **Worker killed**, always the first row of the Server events form: the kills of the span. Its form lists every
  kill and, under *Last logged lines*, the last line each killed worker logged, grouped by its operation (an access or job line) or its message with numbers
  as `#`, with the kills, their share of all the kills (sorted by it), and the workers. Click rows to keep only the
  kills after those lines: an item filter (`["kill_last", "in", [...]]`) that narrows the event rows, the Workers
  panel's ✕ and the histogram's kill markers, nothing else.
* **Downtime**, as bands on the workers' chart and, with *downtime* checked in *Chart items & series*, on the
  histogram: `restarting` (from the line before a server start to the start, when 30 seconds or more: a reload,
  with traffic going on, is no downtime), `database unreachable`
  (`OperationalError`, `InterfaceError`, `PoolError`, "could not connect to server", "the database system is
  starting up", "Connection Pool Is Full", ...; less than two minutes apart, one span), `gateway errors` (requests
  answered 502, 503 or 504), `Odoo.sh could not reach the server` (its `Platform cannot reach the instance`), `no log line at all` (5 minutes or more without a single line between two lines) and
  `requests stalled` (a minute with under 20% of the requests of the median of the 15 minutes before, when that is 20
  a minute or more: the log goes on, but the workers are all held up). The requests stalled are a row of the Server
  events form, not a band of the workers' chart.
* **Workers chart** (a Gantt chart: the *Workers* tab of the form *General Info → Server events → List* opens). One row per worker
  process, labeled by its pid, minute by minute: how busy it was and the type of its longest call. Over a span of 6
  hours or less (a focus or a time interval), every call it ran, as long as it ran: click one for its operation.
  A worker killed at a limit (`timeout after Ns`, or `CPU time limit (N) reached`: Odoo 19 raises in the request
  and the worker exits) ends with a red ✕ and its label turns red; the request it was stuck in, which the log has no
  line for (Odoo logs a request when it ends), is hatched from its last call (or the time limit before the kill) to
  the kill. Hover either for **what it was doing**: each distinct line the worker logged during that request, once, with its time range
  and count (e.g. `base_import: importing 556 rows...`, then `13:31:00 → 14:15:58 ×390 ir.actions.server(2519,) ...`), and
  always the last line it logged, whatever its level (often the access line of its last finished request: what it
  did just before going silent), also under the event in the table and in the exports. The events the
  histogram marks (*Chart items & series*) and the selected ones are drawn as lines. Over 60 processes in the span (a long log: recycled workers get new pids), rows are
  worker slots: a process takes the row of one that ended before it, with a white tick where it changes and the
  pids in the row's tooltip; a process takes the first free row, so the rows below the first fill only while more ran
  at once. Cron jobs blocking workers show up here.
* **Cron workers chart** (the *Cron workers* tab of the same form): the same chart for the cron runs alone, one row
  per process that ran crons, each cell (the database of its longest run) and each run colored by the database it
  ran for: which database's crons keep the cron workers busy. With databases picked, two colors only: theirs in
  blue, every other database's in gray, to see whether the picked ones get to run before the cron worker times out
  (every database's runs stay, over the whole log's span). The subtitle says how many cron worker slots ran at
  once and how many processes took turns in them, e.g. *1 cron worker slot, 11 successive processes (10 killed and
  respawned)*: one worker at a time, replaced each time it was killed. Its kills and stack dumps are those of these workers.
  Cron workers come first; an HTTP worker that ran a cron run gets an *HTTP* row below them. In worker slots, a cron
  worker recycled takes the row of the one it replaces even when they share that minute, so one cron worker at a time
  is one row. Under the chart, a table lists every database of the logs (whatever databases are picked) with its
  successful and failed cron runs per day, on average over the span shown (failed as everywhere else: ended
  `failed`, killed, or logged an ERROR while it ran); never a total, never a column per day. The time interval
  applies; while comparing two intervals, each shows for A, for B (each over its interval's length) and the change.

## Table rows

* **Click** an operation, app or type to open a full-screen page with tabs: its numbers and example log lines
  (slowest, first, first failing), the *details behind the grouping*, its *failures*, its operations (for an app or
  type), the *lines logged while processing* and the *raw log lines*.
* **Right-click** to select it: it becomes a histogram item and a row of the *Selected items* table. Right-click
  again to deselect it.
* The **Select** button on its page does the same.

The *details behind the grouping* tab explains the row. An operation or message is one row because ids, clients
and numbers are collapsed, so the tab lists the values that were there, one table per detail. Click values to
filter the row by them (see *How it filters*). The details are client IPs and the accounts that logged in from
them, session ids (from Odoo 19.4), raw URLs, cron ids and run status. For a warning / error they are the numbers
behind each `#`, the user ids and records named in the message or its traceback, and the client of the request it
was logged during.

*Histogram* (operations, apps and types) first shows when their calls happened, over the time interval (or the
whole log): one bar per bucket, the failed ones in red; a warning / error's and a slow query's forms show the same for
their occurrences and runs. Below it, how long the calls took: the number of calls per span of
milliseconds, the spans growing evenly on a log scale (…, 10, 15, 20, 30, 50, 70, 100 ms, …) so quick and slow calls
both show, with the average, median and p95 marked. It follows the selection, time interval and filters like the rest of the
form. Click a bar, then another one (or the same one again), like the main histogram's time interval: an item filter
then keeps only the calls in the spans from one to the other (*duration ms*); *Clear* under the chart removes it, Esc
drops a half-picked range. While it is on, the bars still count every call, the spans kept highlighted, so another
range can be picked. Past 20,000 calls of one operation the counts are estimated from a sample of them.

*Failures* says why its calls failed. A call fails on an HTTP 5xx, a 4xx other than 404 (a 404 is mostly a
scanner or a stale link), an `ERROR` / `CRITICAL` logged while it ran (matched like the *Logged during* lines, by
worker and time), or a cron / automation run that ended `failed` or was killed. It counts once, whatever the cause.
The tab lists the causes, the failing HTTP statuses and the errors logged while the calls ran (click one to open
it). The table's *fails* and *fail %* columns, the *FAIL* count of *Errors & warnings*, the histogram's *failed*
series, the filter editor's `failed` and `failure` fields and every export count the same failures.

*Requests during runs* (cron jobs only) lists the requests that ran while the cron job ran: those whose span (their
end less their duration) overlaps one of its runs, to the second. Its sheet shows their average time, and the tab
shows the same histogram of them, with their average and the average of every request of the selection marked.
They are re-found by reading the log again, like raw lines.

The *Request time* statistic's *Histogram* button shows that histogram for every request of the selection, with the
average marked. Pick a range of bars the same way to keep only the requests whose duration is in those spans (jobs and
the rest stay): a custom condition `["|", ["kind", "!=", "request"], ["duration ms", "in", [...]]]`; *Clear* drops it.

An app's or type's *Operations* tab lists its operations with the main table's columns: *Columns ▾* picks which (a
choice of its own, kept), clicking a header sorts by it (again: the other way), clicking a row opens it and
right-clicking selects it.

The *Filter editor* statistic's *Reset to defaults* clears the time interval, the comparison, item filters, custom
conditions, *only this IP* and the selected event, and puts every view setting back to its default. The Files and
Databases picks stay.

*Raw log lines* lists the operation's own lines (in log order or slowest first) or the message's occurrences.
*Same worker only* shows, around the picked one, only the lines of the worker process that logged it (for a killed
worker's event, that worker's), so other workers' lines do not get in between; the context lines then count only
its lines. The lines of the databases left out in the Databases box are never shown around it.
Click one to see the lines around it in the file, color coded: the occurrence itself, other occurrences of the
same item, its parent (the request it was logged during) and what was logged during it. Inside each line, like
lnav: the time, process, level (by severity), database and logger of its header, then strings, IP addresses, HTTP
statuses (by class), numbers and exception names, and a traceback's files, line numbers and functions.
*Open in lnav* opens the file in lnav at the picked occurrence, in a new terminal window of the machine logtool
runs on (`x-terminal-emulator`, else `xterm`); only a browser on that machine can.

Matched log lines are the lines that have no timing of their own, such as the ORM trace
`odoo.api: call stock.valuation.layer().search_read(...)` or INFO messages of add-ons. The worker that logged one
was busy with a request or cron job, and that job's own line (logged when it ends) has the timing. So the line is
matched to it by worker and time, and shows what it cost. This needs those lines in the log (`--log-level=debug`
for the ORM trace).

The *Logged during* tab of an operation, app or type also lists the users and records those lines name
(`call sale.order(42,).action_confirm()`, a warning's `(id=7)`), counted once per request. Click one to keep only
the requests that named it. For example, filter `call_button sale.order.action_confirm` by `sale.order(42)`: its
client IPs then show who confirmed order 42.

## Slow-query logs

PostgreSQL's slow-query logs (`pg_slow_queries.log`) load like any log: drop them on the page, alone or beside the
Odoo logs. A file is one when its name says so (`slow_quer…`) or when its first lines are entries:

```
--------------------------------------------------------------------------------
2026-11-10 17:24:10.365 UTC my_db: approximate duration: 41 seconds

SELECT ...
```

Each entry is one query: logged at that time (UTC, the same clock as the Odoo logs), in that database, after
running that many seconds. Its SQL is kept as text, up to 100,000 characters. Runs of the same query with other
values share a *shape*: the SQL with every literal replaced by `?` and lists of values folded into one.

* They follow the selection: files, databases (each query counts as one line of its database), time interval (by
  when it was logged) and the filter editor (kind `slow_query`, fields `duration` and `sql`; see FILTERS.md).
  Item filters leave them alone, and *only this IP* drops them (a query has no client).
* *General Info* counts them; its *List* button scrolls to the **Slow queries** panel, shown only while the
  selection has slow queries (with its own search and *Hide*): one row per
  shape (the 5,000 with the most time), with when its last run was logged, its database, its runs, their total,
  average and longest time, and its SQL with `?` for the literals. Sort by any column, search the SQL and database.
* **Slow queries total**, always the first row: every run, its time, the longest. Its page groups the runs **by the
  tables** their SQL reads (`FROM`, `JOIN`, subqueries) or writes (`UPDATE`, `INSERT INTO`, `DELETE FROM`), WITH
  queries and functions left out: per table, read / write, its distinct queries, runs, total time, share of the slow
  queries' time, average and longest. A query naming several tables is in each of their groups, so the groups add
  up to more than the total. A query's own page lists its tables too. **Right-click** the total row (or *Select* on
  its page) to plot every slow query on the histogram as one item. **Click** tables on its page to keep only their
  slow queries (`["sq_table", "in", [...]]`): the table's rows, the total row and what the histogram plots of slow
  queries (that item and any single query) narrow to them.
* **Click** a row for the page of its longest run: the SQL highlighted (*Formatted* lays it out one clause per line, *As logged*
  keeps it as written, *Copy*), *Same shape* (the runs of its shape: their numbers, durations histogram and list)
  and *Running at the same time* (the requests and jobs of its database whose run overlapped it).
* **Right-click** a row (or *Select* on a query's page) to plot the runs of its shape on the histogram, as occurrences,
  average ms or total ms.
* An operation, app or type's *Logged during* tab lists the slow queries that overlapped its calls, one row per
  shape (its overlapping runs, their time and how many calls they overlap).

Slow-query logs name no worker, so a query is matched to the requests and jobs that ran meanwhile by time (to the
second) and database only: it may belong to another one that ran at the same time.

## Export summary

*Export summary* downloads a JSON copy of the selection to share. It has no database names, file names or raw
lines. Client IPs, session ids and logins become stable pseudonyms (`ip-3`, `session-1`, `user-2`); user and
record ids stay. Database and file names that appear in free text are blanked as whole words, except names shorter
than 4 characters and common words such as `odoo`. IPv4 and IPv6 addresses and email addresses are blanked too.
Operation and cron names come from the database's own configuration and are kept: skim them before sharing the
file widely.

Besides the tables, it has the whole server's workers and events (their messages scrubbed, no database),
every distinct warning / error, the details behind each row, a timeline per cron /
automation rule, per-client activity over time, the logins, the lines per log level, and `limits`: what this
particular log cannot show (no DEBUG lines, no session per request, ...). `fields` explains each key.
Slow queries are counted (`slow_queries`: by shape and the longest runs) without their SQL.
*Import summary* opens one again, read-only.

## Export HTML

*Export HTML* downloads the page itself as one standalone `.html` file that opens in any browser, offline. It shows
the current selection as it is on screen (time interval, filters, chart items, table and error settings) and only
the selected databases: the others are not even named. File names and raw log lines are left out. The selected
databases' own data is kept as it is. What lines without a database (*None*) logged is censored: every operation and
message that shows up in such a line (and the apps and types they belong to) is scrubbed like *Export summary*'s
(the other databases' and the files' names, IPs, emails), with client IPs, sessions, logins, user ids and record ids
as stable pseudonyms (`ip-3`, `uid-1`, `sale.order(id-4)`).

It opens read-only: sorting, filtering and grouping the tables, chart items, bucket size and timezone still work;
picking another database or time interval, focus, item filters, the filter editor and raw log lines do not. With a
time interval (or a focus) the histogram shows just that span, at the finer bucket sizes of *Focus interval*. The
details popup is kept for the top 100 operations, every cron, automation and module-loading operation, and the top
50 apps, types and errors, and for the longest run of the 100 slow-query shapes with the most time, whose SQL has
every literal replaced by `?`. The filter itself stays out of the file. The page only says which kinds of filter are on
and how many, and the table and errors search boxes are emptied.

## Export text

*Export text* downloads the current selection as a plain-text report in three parts, separated by `=====` lines:

1. an ASCII histogram of the requests, one line per bucket (at most 60);
2. every operation with its calls and average ms, each followed by its *Details behind the grouping* (except the
   client IPs, which are left out of the file but still filter), then the slow queries, one line per shape (runs,
   total, average and longest time; not their SQL);
3. every occurrence's own log line, marked `>`, with the 3 lines before and after it, oldest first.

It holds one database and the lines without one (*None*). While two databases are selected, the button is disabled.
The raw lines are only the selected database's own: the other databases' lines and the lines without a database are
skipped, both as occurrences and as context. Nothing is censored, so the file holds raw log lines. It grows to about
three times the size of the log it covers.

## Performance

Measured on a 200 MB, 34-day log (about 1.1 million requests) on 12 cores:

| | time |
|---|---|
| load | 3 s |
| first analysis | 1 s |
| time interval | 0.1–0.5 s |
| anything already computed | ~0.05 s |
| raw log lines | 0.1–2 s |
| a new item filter or custom condition | 4–5 s |
| memory peak | about 750 MB |

Many files: 48 daily logs (2.9 GB, about 20 million lines; 12 cores, while another logtool was also parsing):

| | time |
|---|---|
| first load | 44 s |
| loading the same files again | 10 s |
| 10-day interval | 1.8 s |
| raw log lines | 0.1–4 s |
| a new item filter | 42 s |
| memory | about 1.3 GB, 3 GB with a filter |

How:

* **Many files load together.** New files are decompressed at the same time and parsed in one batch: all their
  chunks share the worker pool, instead of one file after another.
* **Parse cache.** Loading logs that were loaded before reads their parsed chunks back from
  `~/.cache/logtool/logtool-parsed`. Each entry is keyed by the file's content (its size, first and last MiB), the
  parser's own code and the *Only read database* setting, so a changed file or a new logtool version parses again.
  The cache is kept under 4 GB, and the least recently used entries go first. It is only used in a directory of
  your own that nobody else can write to. `LOGTOOL_PARSE_CACHE=0` turns it off.
* **Only read database.** The other databases' lines are skipped right after their header is matched.
* **Merging.** The main view, the histogram and time intervals merge only what they show. What an item's details
  and the export read is merged the first time it is needed.
* **Slowest first** looks only at lines whose timing could make the list. The operation's own percentile sample
  says how slow its slowest calls are, so the rest are passed over without being parsed.
* **Parsing.** Big plain-text logs are parsed in parallel chunks of up to 64 MB; the worker processes start with
  the server. Chunks are cut at the start of a log entry, so a traceback always stays with its message. A new file
  is parsed without blocking other requests.
* **Time intervals.** Each chunk's result is kept. An interval reuses the chunks inside it and re-reads only the
  two edges.
* **Memory.** Parsed chunks and merged results keep their per-minute numbers in packed arrays (about 40 bytes a
  minute instead of ~230).
* **Raw log lines** are re-read from the files. The read runs on every core, one parser chunk per process, and only
  over the chunks that overlap the time interval. *Log around it* seeks straight to the chunk holding the line.
* **Item filters and custom conditions** re-parse the selected files (in parallel, outside the lock other requests
  wait on). Only the current filter's parse is kept, so going back to an earlier filter parses again.
* **Compressed logs** (.gz, .bz2) are decompressed once to a temp file, so they get the same parallel parsing and
  seeking. Without the disk space for that, they are read in one piece and an interval re-reads the whole file.

Known limits:

* Seeking to an interval assumes log lines are at most ~3 minutes out of order.
* A warning whose request ends in the next chunk, or just outside the time interval, is not matched to it (and an
  ERROR there does not make that request a failed one). That is at most one request per worker per chunk boundary.
* Percentiles (p95) come from a sample of up to 20,000 calls per operation, so they are estimates on busy
  operations.

## Where files go

Uploaded logs and decompressed copies live in `~/.cache/logtool/logtool_<random>/` while the server runs and are
deleted when it stops. Folders left behind by a crash are removed at the next start. The parse cache is
`~/.cache/logtool/logtool-parsed/`. Delete that folder to drop it.

## Security

The server listens on `127.0.0.1` only. It refuses requests whose `Host` is not a loopback name (DNS rebinding)
and writes whose `Origin` is another site. `--host 0.0.0.0` exposes the loaded logs to your network and prints a
warning. *Live log* and *Open in lnav* only answer a browser on that machine.

## Documentation

* [FILTERS.md](FILTERS.md): the filter-domain language, for people and for agents writing domains.
* [SRS.md](SRS.md): the software requirements specification (what logtool must do, and why).
* [ARCHITECTURE.md](ARCHITECTURE.md): where the code is, module by module, and the rules it follows. Start here
  to change logtool. [AGENTS.md](AGENTS.md) is the short version for AI coding agents.
* [CHANGELOG.md](CHANGELOG.md): what changed in each version.

## Tests

```bash
pip install -e ".[test]"
python -m logtool.profiler --selftest   # the parser's built-in checks
python -m pytest                        # the web app: broken files, odd input, API edge cases, intervals
python tests/run.py                     # the same cases without pytest
python tests/run.py cron domain         # only the cases whose name contains one of these words
```

The cases are in `tests/test_*.py`, one module per subject (loading, API, details, cron, filters, domain, chunks,
exports, slow queries, command lines). `tests/test_layout.py` checks the layout of the code itself.

## License

MIT.
