# Changelog

All notable changes to logtool. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and versions follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [1.4.0] - 2026-12-17

### Added

- **Live log**: a header button, before anything is loaded, asks for the path of a log file of this machine (the
  one Odoo's `--logfile` writes) and watches it: every 2 seconds what was appended is parsed into new chunks and the
  page analyzes again, quietly, so the histogram and tables follow. Instead of a time interval, the histogram's *All ·
  1 min · 10 min · 1 h* buttons pick a window by the clock, moved on every 2 seconds, which filters every panel (empty
  when nothing was logged in it) and is the histogram's focus: only those minutes, up to now. Updates pause while a
  *Raw log lines* tab is shown and catch up when it is left. No comparison while live; *Stop* keeps
  the file as last read (`/api/live`, `routes_live.py`, `live.js`). The analysis keys of a file now carry its
  generation, so the rows and histogram the page holds are sent again when it grew.
- **Server shutdowns** are operations: each `odoo.service.server: Initiating shutdown` line is one call of
  `server shutdown`, type `shutdown`, in the operations table (Odoo logs no duration for it: 0 s).
  Background jobs (cron, automation, module-load, shutdown) always get their own timeline on the histogram, not
  only when among the 500 operations with the most time: a shutdown, which takes none, was never drawn.
- **Open in lnav** in *Log around it*: opens the file in lnav, in a new terminal window (`x-terminal-emulator`,
  else `xterm`), at the picked occurrence (`/api/open_lnav`). Only from a browser on the machine logtool runs on.
- **Cron workers** tab of the *Server events* form: the Workers chart for the cron runs alone, one row per process
  that ran crons, each cell and run colored by the database it ran for (`/api/workers?cron=1`). HTTP workers that
  ran a cron get their own rows; in worker slots, a recycled cron worker and its replacement share a row even when
  they share a minute, and a process takes the first free row rather than the one free longest, which after any
  overlap made consecutive processes alternate between two rows (both tabs). Under the chart, a table of every
  database in the logs (whatever databases are picked) with its successful and failed cron runs per day on average
  over the span shown, while comparing those of A, of B and the change (`/api/cron_days`). The subtitle counts
  the cron worker slots and the successive processes in them (`cron_slots`): *1 cron worker slot, 11 successive
  processes (10 killed and respawned)*. With databases picked, the chart has two colors: the picked ones' runs and
  every other database's (gray).
- **Filter by IP** statistic: what the average client IP did, and a *List* button opening every client IP of the
  selection (the busiest 500, searchable by IP or login) with its requests, request time, average ms, how long it was
  active and its logins (shown when the log holds one). Click one to narrow the whole report to it (the global IP
  filter); again to show every client (`/api/clients`).
- The *Filter editor* statistic says **Filter active** whenever a filter is on (files and databases picked are not
  one).
- The slow queries table, the server events table and the Workers chart moved off the page into forms of *General
  Info*: *Slow queries → List* opens the slow queries; a new **Server events** statistic's *List* opens the events,
  one row per kind, with the Workers chart as a second tab. `panels.hidden` no longer takes `"workers"`,
  `"slow_queries"` or `"events"` (still read from older domains, and ignored); selecting an event no longer opens a
  Workers panel.
- Every table sorts by a clicked column header, again the other way (numbers read with their units).
- *Log around it* colors each line like lnav: the header's time, process, level, database and logger, then strings,
  IP addresses, HTTP statuses, numbers and exception names, and a traceback's files, lines and functions.

- **Server events panel** (closed until opened): one row per kind of event (worker killed, server start, registry
  loaded, worker recycled, stack dump) and one for the **requests stalled**, with their count, workers, databases,
  first and last. A row opens the kind's form: those numbers and a table of every event of the kind (the stalls:
  every span), each opening its own form; right-click events there to select them. The workers killed form keeps its
  *Last logged lines* tab (the `kill_last` filter). Domain: `panels.hidden` takes `"events"`.
- **Slow queries panel**, shown only while the selection has slow queries, with its own search, sort and *Hide*
  (`panels.hidden`: `"slow_queries"`). *General Info*'s *List* scrolls to it.
- **When the calls happened**: the *Histogram* tab of an operation, app or type, and those of a warning / error
  (new) and of a slow query's *Same shape*, chart its calls (occurrences, runs) over the time interval, or the whole
  log, one bar per bucket, the failed ones in red (`/api/detail` sends `timeline`).
- **Pick a range of durations**: on a form's duration histogram and the *Request time* popup, click a bar and then
  another (or the same one again) to keep only the calls in the spans from one to the other, like the main
  histogram's time interval; *Clear* drops it, Esc a half-picked range.
- **An app's or type's operations** in its form have the main table's columns, a *Columns ▾* menu of their own
  (kept) and sort by a click on a column header.
- **The Databases box searches the databases** once logs are loaded: only the pills whose name holds what is typed
  show. Enter reads only the database typed, as before.

- **Every slow query as one chart item**: right-click the *slow queries total* row (or *Select* on its page)
  (`{"slow_query": "*"}`). **Filter by table**: click tables on its page to keep only their slow queries
  (`sq_table` in the domain): the slow-query rows, the total and the histogram's slow queries narrow to them.

- **Slow queries by table**: *By slow query* starts with a *slow queries total* row; its page groups every run by
  the tables its SQL reads (FROM, JOIN, subqueries) or writes (UPDATE, INSERT INTO, DELETE FROM), a query being in
  the group of each table it names: read / write, distinct queries, runs, total time, % of the slow-query time,
  average and longest. A slow query's own page lists its tables.

- **Workers killed total**: the first row of *By server event*. Its form groups the kills by the last line their
  worker logged (its operation, or its message with numbers as `#`): kills, % of the kills (sorted by it), workers.
  Its rows are an item filter on the kills (`kill_last` in the domain): the event rows, the Workers panel's ✕ and
  the histogram's kill markers narrow to them.

- **Server event form**: clicking an event (a row of *By server event*, a ✕ or ◆ in the Workers panel, a selected
  event's chip) opens its form: the message, what the worker was doing, and the raw log lines around it.
  Selecting events moves to right-click (and the form's *Select*).
- **Same worker only** in every *Raw log lines* view: around the picked line, only the lines of its worker process
  (a killed worker's own, for a kill), the context lines counting only those.

- **Stack dumps**: Odoo's `dumpstacks` (SIGQUIT, often sent just before a forced restart) is read: per worker, a
  `stack dump` event with the URL, user and SQL / Python seconds of the request it was running (or idle) and the
  deepest frames of Odoo's code. The Workers panel marks it ◆ and draws that request back to when it started.
- **Stalls**: a minute whose requests fall under 20% of the median of the 15 minutes before (when that is 20 a minute
  or more) is downtime of its own, `requests stalled`: the log goes on, but the workers are all held up.
- **Why a worker was killed**: the lines it logged during the request it died in (that request never gets an access
  line) are kept with the kill, shown on its ✕ and stuck request in the Workers panel, under the event in the table,
  and in the exports and `logtool-report`.
- **Downtime**: when the server or its database was down, inferred from the log: restarts (the gap before a server
  start), database connection errors (`OperationalError`, "could not connect", "Connection Pool Is Full" ...),
  gateway errors (502 / 503 / 504) and silences (5 minutes or more without a log line). Bands on the Workers panel,
  and on the histogram with *downtime* checked (`chart.markers` `"down"`).
- **Killed workers in the Workers panel**: a worker killed at its time limit ends with a red ✕, and the request it was
  stuck in (which the log never writes: Odoo logs a request when it ends) is drawn up to the kill.
- **Duration filter on every request**: the *Request time* histogram's bars click to keep only the requests in
  those spans of durations (jobs and the rest stay), written as a custom condition
  `["|", ["kind", "!=", "request"], ["duration ms", "in", [...]]]`.
- **Reset to defaults** on the *Filter editor* statistic: clears the time interval, the comparison, item filters,
  custom conditions, *only this IP* and the selected event, and resets the view; the Files and Databases picks stay.
- **Selected server events**: the table's new **By server event** grouping lists the server's events (the
  separate *Server events* table is gone); click rows to select several. Both charts mark them, the Workers panel
  opens and lists them (✕ each, *Zoom to selected*, *Deselect all*); the time interval does not change. In the
  filter editor they are the new selection field `event`.
- **Failures**: every operation, app and type counts its failed calls. A request fails on an HTTP 5xx, a 4xx other
  than 404, or an ERROR / CRITICAL its worker logged while it ran: Odoo answers a failed RPC call (a `UserError`, an
  `AccessError`) with HTTP 200, so the 5xx count missed most failures. A cron run fails when it ends `failed`, is
  killed, or logs an ERROR; an automation-rule run, when it ends `failed`. They show as the table's *fails* and
  *fail %* columns (sortable, on by default), a *FAIL* count in *Errors & warnings* with its causes, the histogram's
  *failed* series, and a *Failures* tab on an operation, app or type: the causes, the failing HTTP
  statuses and the errors logged while its calls ran. The filter editor has the fields `failed` and `failure`, the
  series `fails` and the columns `fails` and `fail_pct`. The interval comparison, the exports and
  `logtool-report` (text, CSV, JSON) carry them too. The *first failing* example line is now the first failed call.
- **Workers and server events**: how busy the server's workers were, for the whole server (every database of the
  selected files, whatever the Databases selection and filters keep: workers are shared). The *Workers* statistic
  gives the average number of busy HTTP workers, the most HTTP calls in flight at once and the number of HTTP
  workers (the most processes that ended a call in one minute; none for a threaded server). The server's own events (server start, registry loaded, worker killed by its time, memory or
  CPU limit, worker recycled) are marked on the histogram, the kinds chosen in *Chart items & series* (none by
  default), and listed by the table's *By server event* grouping. A new *Workers* panel (closed until opened or an event is
  selected) shows one row per worker process (per worker slot past 60 processes, a recycled worker's successor
  taking its row), minute by minute, and every call over a span of 6 hours or less. The
  filter editor has the setting `chart.markers` and the panel `workers`. The exports and
  `logtool-report` carry them, the events' messages scrubbed. Parsing takes about 10% longer and 15% more memory (every call's span is
  kept for the peak).

- **Comparing two time intervals**: with a time interval selected (A), shift + click two histogram bars, click
  *Compare…* then two bars, or type a second interval in the top bar (B). The earlier of the two is always A. The
  page then shows the change from A to B: the statistics, the operations / apps / types table (its footer: A's,
  B's and the change), the selected items, the errors and warnings, and the slow queries. A *Δ value | Δ %* toggle
  shows the change as `+120` or `+35%` and the tables sort by it, up or down; hover a number for A's and B's. Each
  number is computed in its own interval (shares change in points, `pp`). Rows found in only one interval are marked
  *new* or *gone*, and *?* where that interval sent only its busiest rows. An item's form shows the change in its
  numbers, details behind the grouping, lines logged during it and operations, with the durations of A and B
  overlaid, and its raw lines from A or B. B is shaded orange on the histogram, and *Focus A and B* shows the two
  side by side, the time between them cut out and marked. In the filter editor it is the `compare` term (two
  bounds, like `time`). Export HTML carries the comparison; the summary and text exports hold A.

### Changed

- The *Workers · whole server* statistic is gone (and its two rows while comparing); the exports keep the numbers.
- The filter editor writes the databases selected (`["database", "in", [...]]`, `=` for one) instead of the long
  list of those left out.
- The table no longer groups *By slow query* or *By server event*: they have their own panels (`table.group` is
  `operation`, `app` or `type`).
- The Workers panel no longer draws the requests stalled: they are a row of the Server events panel.
- *Find databases in a log file…* is gone: the Databases box reads *Filter on db* and searches the loaded ones.

- The table's default columns: *type*, *sql s*, *py s*, *fails*, *ms/qry*, *5xx* and *bottleneck* are hidden; *sql%*
  and *py%* are shown.

- A time interval no longer rebins every operation's own timeline just to learn the histogram's bucket size:
  only the whole selection's histogram needs those. Intervals (and so comparisons, which read two) answer about
  10% faster on a 1 GB log.

### Fixed

- *Raw log lines* of a cron job listed a run killed in another chunk or log file than it started in (a daily
  rotation) even when its database was left out in the Databases box; the table did not count it.
- The Cron workers chart, with databases picked and no time interval, ended at the picked databases' last line:
  later runs of the other databases were cut off. It spans the whole log now.
- Cron runs killed at the worker time limit were missed, and so were the server's events (worker killed, recycled,
  server start), in Odoo 19 logs: they name the server's logger with its class (`odoo.service.server.PreforkServer`,
  `.WorkerCron`), now read as `odoo.service.server`. A cron that always times out now shows in the operations table.
- *Reset* left the Workers panel on screen with the unloaded logs' workers.
- *Log around it* (the raw log lines of a form) showed the lines of the databases left out in the Databases box.

- Requests to routes starting with `/ai/`, `/my/` or `/hr/get_` (such as `POST /ai/generate_response`) are their own
  operations: their first segment was taken for a language code and dropped, so they all fell into "page /*". A
  module's files (`/hr/static/...`) are its own `static hr`, no longer `static static`. Other `/hr/` pages are
  still a Croatian website's (`/hr/shop/...` is `/shop/<*>`).
- A killed worker's event also shows the last line the worker logged, whatever its level, not only the warnings,
  errors and debug lines of the request it died in: a worker that went silent had nothing under its kill (25 of the
  35 Odoo.sh kills of one day). Its own "limit reached" line does not count, and a kill in a later chunk still gets it.

- A worker killed at its CPU time or memory limit (logged by Odoo at INFO) is now an ERROR among the warnings and
  errors too, like the timeouts and Odoo.sh kills.

- **Odoo.sh**: a worker killed by Odoo.sh's supervisor (`odoo.sh: Worker process (pid=N) was killed by signal 9 (most
  likely hit a memory limit, ...)`, process 0) was only an error, not a server event: it is now a `worker killed` event
  of worker N, with its stuck request and what it logged meanwhile (e.g. `web_export_xlsx`), and a cron run it cut
  short counts, with status `killed (signal 9)`. `Platform cannot reach the instance` is downtime of its own,
  `Odoo.sh could not reach the server`.
- The worker count read high around a restart or a recycled worker (10, 11 or 18 for 9): old processes go on ending
  calls after the new ones have started (a graceful reload lets them finish). The hand-overs the server logs now
  count once: for 10 minutes after restarts, the workers are those of the biggest generation (each process belongs
  to the restart before it was first seen, to the second: Odoo.sh can restart twice in 20 seconds); after a recycled
  or killed worker, it and the one started in its place. All 50 days of a 9-worker Odoo.sh log now read 9.
- What a killed worker was doing: its first line (what its request started with, e.g. `importing 556 rows...`) could
  be pushed out by hundreds of repeats of one warning, or be in an earlier parsed chunk than the kill (a 45-minute
  request often spans two). Each distinct line is now kept once with its time range and count (`13:31:00 → 14:15:58
  ×390 ... ir.actions.server(2519,) ...`), warnings with their own text (ids kept), and what the worker logged at
  the end of earlier chunks joins its kill, back to when its request began.
- The Workers panel drew only the first 20,000 calls of a short span, so a busy span looked idle after them: past
  that, it shows the span per minute and says how many calls there are.
- A cron run started with *Run manually* (`ir.cron/method_direct_trigger`) runs inside that request, but was also
  counted as a cron run, so its time counted twice. It is now one of the lines logged during the request; the raw
  lines agree. Only the runs that began after the request did: on a threaded server (crons and requests in one
  process), a scheduled run that ended before it stays a cron run.
- The histogram's *failed* series had a scale of its own, so 5 failures could look as tall as 50,000 requests: it
  now shares the requests' scale.
- Server events stopped at the 5,000th (about a month of a busy Odoo.sh log: registry loads come every few
  minutes), so the table and the histogram showed none after it while the Workers panel still did. Kills and
  restarts are now always all sent, and a frequent kind past 10,000 is thinned evenly over the span (the table says
  so). A kind with more than 150 events in view is drawn as ticks along the top, not full-height lines that fill
  the chart.
- Server events: Odoo 19's `odoo.registry: Registry loaded` and cron workers' `WorkerCron (N) max age (Ns) reached`
  were not recognised; a `CPU time limit (N) reached` kill drew no stuck request; a reload (`Reloading server`, no
  gap in the log) was drawn as downtime; the Workers panel drew every server event, not the kinds chosen.
- One page could show up as several operations: a segment of its URL became `<id>`, `<slug>` or `<token>` by its
  shape, and a slug of 24 characters or more was taken for a token, so `/shop/category/desks-7/page/2` and
  `/shop/category/office-chairs-and-desks-7/page/2` were two rows. Ids, slugs and tokens now all become `<*>`
  (`/shop/<*>`), since one Odoo route takes any of them. Filters and chart items saved with the old names no longer
  match.
- Server events: a log with more than 5,000 events in one parsed piece (a `.gz` / `.bz2` file, or one under 24 MB,
  full of `Registry loaded`) lost every kill, restart and stack dump after the 5,000th. Those are now always kept.
- Server events: Odoo saas~19.4's own `Virtual memory limit (N) reached.` and `Max request (N) reached.` (logged by
  the worker, under `odoo.service.server.WorkerHTTP` / `.WorkerCron`) were neither kills nor recycles.
- A worker's own `memory limit ... reached` line was listed as what it was doing before its kill, and the Workers
  chart drew it stuck since its last call: Odoo logs that line once the request ended, then the worker exits.
- A kill could list, as what its worker was doing, lines of a request that worker had finished before it when they
  were in an earlier chunk or file.
- The Workers chart's kill tip read the worker's pid as its limit (`Worker (14) CPU time limit (60)`: 14 s).
- A stack dump's *log lines* listed every dump logged in the same second, other processes' too.
- A silence (minutes without a single line) was also reported as requests stalled; a one-minute Odoo.sh *cannot
  reach the instance* span was 0 s long.
- A cron run killed in another chunk or file than it started in counted in the table but drew no busy time in the
  Cron workers chart, so its worker looked idle.
- An Odoo.sh kill line logged at INFO was no cron run in the table but was one in the raw lines.
- A cron run killed in another file than it started in was listed among the raw lines of a database it did not
  run for.
- Slow queries: a long SELECT named only the tables in its first few hundred characters (the shape is cut short);
  the tables are now read from a full query of that shape.
- The client IP list showed only the IPs kept for the details; each IP now has all its requests and its time.
- Comparing two selections, the slow-query table ignored the slow-query filter; *All slow queries* as a chart item
  summed every shape, filtered out ones too. Sorting a compare table put `±0` and `new` among the numbers at random.
- *Refresh* kept the Workers, Cron workers and IP list caches, so they showed the logs as they were.
- Live log: a line cut short at the end of the file, or a traceback still being written, stayed as first read; a
  file rotated or truncated to a bigger size was not read again; a filter's parse read past the last poll; the page
  could miss a change made between two polls; and a slow-query log was accepted, then read as an Odoo log.

## [1.3.0] - 2026-11-18

### Added

- **Killed cron runs**: a cron run whose worker Odoo killed at its time limit (`WorkerCron (1234) timeout
  after 900s`, logged by the main process without a database) never logs its end, so it was missing from the cron's
  runs. It now counts, from its `starting` line to the kill, in the cron's own database, with status
  `killed (timeout)`: an item filter on that status lists them. A run whose start and kill are in different log files
  (a daily rotation in between) or in different chunks of a big file counts too, with the file of its kill, as does
  one that started before a selected time interval and was killed in it.

### Changed

- **Code layout**: the two big modules are split into small ones, one concern each. The parser is now the
  `logtool/parser/` package (16 modules, standard library only) and the web app the `logtool/web/` package
  (24 modules). `logtool/profiler.py` and `logtool/app.py` remain as front doors, so `logtool`, `logtool-report`,
  `python -m logtool.profiler` and `from logtool import profiler` work as before; what logtool does and how fast it
  does it are unchanged. [ARCHITECTURE.md](ARCHITECTURE.md) maps every module and lists the rules, which
  `tests/test_layout.py` checks. The tests are split by subject too (`tests/test_*.py`); without pytest they now run
  with `python tests/run.py` (was `python tests/test_logtool.py`).
- **Frontend layout**: `logtool/static/app.js` is split the same way into 14 plain scripts, one concern each
  (`core.js`, `api.js`, `histogram.js`, `tables.js`, `details.js` ...), loaded in the order
  `logtool/templates/index.html` lists them. Still no build step and no modules; Export HTML inlines every script in
  that order. The page works as before.
- The parse cache key covers every module of the parser. Logs cached by an earlier version are parsed once more.

### Fixed

- The *logged user id* and *logged records* details of an operation, app or type listed equally frequent values in
  a different order on every run, and past 200 distinct values kept different ones: the values were counted in an
  order that changes from one worker process to the next. The same log now gives the same details, and the same
  exports, every time.
- *Slowest first*: lines that are equally slow in several files were listed in the order of the files' internal
  (random) ids. They are now in the order the files were loaded.
- *Slowest first* on a cron job, automation rule or module loading with more than 400 runs read the files twice:
  the quick look that skips fast lines only reads access lines, found none and started over.
- A slow-query log or an exported summary unloaded while it was still being read stayed in memory, and a slow
  query of it could still be opened.

## [1.2.1] - 2026-11-18

### Added

- **Single-file release**: every GitHub release carries `logtool.pyz` and `logtool-report.pyz`, built with
  [shiv](https://github.com/linkedin/shiv). Download one, make it executable and run it: no clone, no virtualenv.
  Pushing a new version to `main` publishes the release, with this changelog's section as its notes.
- **Slow-query logs**: PostgreSQL's `pg_slow_queries.log` loads like any log, alone or beside the Odoo logs, with
  its own parser. Its queries follow the file, database and time selection and the filter editor (kind
  `slow_query`, fields `duration` and `sql`). The table lists them *By slow query*, one row per shape (the runs of
  one query whatever its values); a query's page shows its SQL highlighted and laid out, the runs of its shape and
  what ran at the same time. Right-click a row to plot its runs on the histogram (`chart.item` `{"slow_query": shape}`). Operations, apps and
  types list the slow queries that overlapped their calls under *Logged during*. The exports count them; only
  Export HTML carries their SQL, with every literal replaced by `?`.
- **Duration item filter**: click a bar of an operation's, app's or type's *Histogram* tab to keep only its calls in
  that span of durations; the bars keep showing every call, so more spans can be added. In the filter editor it is the `duration ms` field, spans of ms like `"100-150"` or
  `"5000-"`, usable as an item filter or a custom condition.
- **Requests during runs**: a cron job's details show the average time of the requests that ran while it ran (their
  span overlaps one of its runs), and a tab with a histogram of how long they took, beside the average of every
  request of the selection.
- **Request time histogram**: a *Histogram* button on the *Request time* statistic shows how long the requests of
  the selection took, with their average marked.
- **Only this IP**: a button in every *client IP* table narrows the whole report to that client. Only its requests
  and the warnings logged during them are kept; jobs and unclaimed warnings are dropped. While it is on, the top bar
  shows a *Client IP* button that clears it. In a domain, this is the new top-level `ip` field.
- **Export text**: downloads the current selection as a plain-text report. It has three parts: an ASCII histogram
  of the requests; every operation with its calls, average ms and the details behind its grouping (client IPs
  left out); then each occurrence's log line with the 3 lines before and after it, oldest first. It holds one
  database and the lines without one: with two databases selected, the button is disabled. Its raw lines are the
  selected database's own: other databases' lines and lines without a database never appear, not even as context.
- **Export HTML** no longer carries what the filter names. The page says only which kinds of filter are on and how
  many (the server writes this itself and ignores the browser's text), and the table and errors search boxes are
  emptied.
- **Export HTML**: downloads the page as one standalone, read-only `.html` file of the current selection. Only the
  selected databases are in it (the others are not named), as they are; what lines without a database logged is
  censored (IPs, sessions, logins, emails, user and record ids pseudonymized); the details popup is kept for the top
  100 operations, every cron / automation / module-loading operation and the top 50 apps, types and errors. With a time interval or a focus, its histogram shows just that span.
- **Histogram** tab in the details of an operation, app or type: how many calls took how long (ms, log scale), with
  the average, median and p95 marked.

### Fixed

- With a warning or error selected in the histogram, choosing a time interval in which it was not logged emptied
  the operations table: the pinned issue's rows replaced the operation rows.
- With an item filter or an IP filter, a login line whose request is filtered out no longer pairs with that worker's
  next login request. Before, the export's logins and a warning's client accounts could show an account logging in
  from the wrong IP.
- With an item filter or an IP filter, the WebSocket / long-poll connections counted as *held open* are only those
  the filter keeps.

### Removed

- **Python 3.9**: logtool now needs Python 3.10 or newer. 3.9 reached its end of life in October 2025, and
  GitHub's current Ubuntu runners no longer provide it.

## [1.2.0] - 2026-10-11

### Added

- **Only read database**: set a database before loading logs (Databases box, `logtool --db NAME`, or
  `logtool-report --only-db NAME`). Every other database's lines and their tracebacks are skipped right after their
  header is read, so multi-database logs load faster and use less memory. Lines without a database are always read.
- **Find databases in a log file…**: lists the databases of a plain or .gz log, with line counts and a search box,
  read in the browser without uploading the file.
- `--version` on `logtool` and `logtool-report`.
- `logtool-report --since` / `--until` accept a date, a minute or a second, with a space or a `T`.
- The filter editor accepts the automation and module-loading details `rule id`, `records processed` and
  `modules`, and the bare `#` detail of a message that starts with a number.
- The tests also run under pytest; continuous integration on Python 3.9–3.13.
- Project documents: software requirements specification (`docs/SRS.md`), CONTRIBUTING, SECURITY, this changelog.

### Fixed

- Export summary: a log file named `odoo.log` turned every `odoo` in the export into `[redacted]`. Names are now
  blanked as whole words only, and every log suffix is stripped (`acme-prod.log.gz` blanks `acme-prod`). IPv6
  addresses are blanked too.
- Percentiles (p95) were wrong after merging chunks of very different sizes: each chunk's sample now weighs as
  many calls as it stands for.
- The parse cache could return another file's results for logs between 1 and 2 MiB that share their first MiB.
- The parse cache is only read from a directory of the user's own that nobody else can write to (it is unpickled).
- Colored console logs: raw log lines, *Log around it* and the database scan found nothing, and big files could
  be cut between a message and its traceback.
- A line with an impossible timestamp (`2026-02-31`) was a log entry for the raw-line views but a continuation
  line for the parser.
- Lines of an excluded database could still claim warnings in the raw-line views.
- A late answer to an earlier selection could replace a newly picked time interval, or bring back the results of
  the database read before.
- Changing *Only read database* while a filter was being applied could cache the old database's results.
- Changing *Only read database* no longer freezes the page while a log is loading.
- Reset now also clears *Only read database*.
- Typed timestamps such as `2026-02-31 10:00` or `25:99` were silently rolled over instead of rejected.
- Exception classes were not counted in the web app, and an ERROR without a traceback could take the next
  unrelated one's.
- Unloading a .gz / .bz2 file while it was being decompressed left the decompressed copy on disk.
- JSON request bodies that are not objects, a non-numeric comparison on a number field, and an imported summary
  with a broken file count now give a clear error instead of a server error or an empty result.
- `Host: [::1]` (IPv6 loopback without a port) was refused.
- `logtool-report - -` crashed; a filter that matches nothing was reported as "no Odoo log lines recognised".
- The worker pool's `pymp-*` folders piled up in `~/.cache/logtool`: they now go to the system temp directory,
  and unused ones left by earlier versions are removed at start.
- An upload error was not shown when the file list could not be reloaded either.
- Stopping `logtool` with `kill` (SIGTERM) or by closing its terminal left its worker processes running and its
  uploaded files on disk; it now cleans up as on Ctrl+C. `logtool-report` stops on Ctrl+C or SIGTERM without a
  traceback, with exit status 130.

## [1.1.0] - 2026-09-30

First packaged release: the `logtool` web UI and the `logtool-report` command, with `install.sh`.

[Unreleased]: https://github.com/alwhi-odoo/logtool/compare/v1.4.0...HEAD
[1.4.0]: https://github.com/alwhi-odoo/logtool/compare/v1.3.0...v1.4.0
[1.3.0]: https://github.com/alwhi-odoo/logtool/compare/v1.2.1...v1.3.0
[1.2.1]: https://github.com/alwhi-odoo/logtool/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/alwhi-odoo/logtool/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/alwhi-odoo/logtool/releases/tag/v1.1.0
