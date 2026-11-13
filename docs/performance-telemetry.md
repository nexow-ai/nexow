# Anonymous performance telemetry

One anonymous sample per session, sent when the tab is hidden, so a slow load shows up on real
devices and not only on the machine that built it. This page is the exact contract: what is
collected, what never is, when it is sent, how to switch it off, and how to read it.

The user-facing description is in `docs/PRIVACY.md` ("Anonymous performance data"). If you change
what is collected, change both, and `server/utils/rumSample.ts` (the allow-list) with them.

Anonymous **error reports** follow the same contract and the same switch; they are described in
[Error reports](#error-reports) at the end of this page.

## What a sample contains

| Field | Meaning | Form |
|---|---|---|
| `build` | App version (`0.35.1`) | string, `[0-9A-Za-z.+_-]{1,40}` |
| `device` | `phone` / `tablet` / `desktop`, from pointer type + width | enum |
| `cores` | `navigator.hardwareConcurrency` as `1-2` / `3-4` / `5-8` / `9+` / `unknown` | bucket |
| `mem` | `navigator.deviceMemory` as `<=2` / `4` / `8+` / `unknown` | bucket |
| `net` | `connection.effectiveType`: `slow-2g` / `2g` / `3g` / `4g` / `unknown` | enum |
| `boot` | how the boot got its data: `snapshot` (device snapshot + delta), `cold` (full cloud pull), `offline`, `unknown` | enum |
| `bootMs` + `steps` | total boot and each step: `migrate`, `hydrate`, `layout`, `mount`, `widgets`, `posters` | ms, 0–600 000 |
| `lcp`, `cls`, `inp` | Core Web Vitals (null when the browser does not report one) | ms / unitless |
| `longTasks`, `longTaskMs` | count and total duration of main-thread tasks over 50 ms | numbers |

## What is never collected

No account or user id, email, IP address (the route never reads the caller's address), URL or path,
user-agent string, referrer, widget/workspace/prompt/connection content, or anything timestamped
finer than the server's own `created_at`. Device facts are **buckets**, so a sample cannot single
out a machine.

This is enforced, not promised: `parseRumSample` (`server/utils/rumSample.ts`) builds the insert
from an allow-list, drops unknown fields, clamps every number, and rejects anything outside the
enumerations. The `perf_samples` table has no identity columns at all (migration 0163), RLS on with no
policies, and every privilege revoked from the API roles.

## When it is sent (and when it is not)

`app/plugins/rum.client.ts` measures locally, and **sending is gated on every attempt**
(`mayCollect`, `app/perf/rum.ts`): all of these must hold —

1. the visitor accepted the first-run cookie notice;
2. the account is **not** in privacy mode;
3. Settings → General → Performance data is on (default on; replicated, so it follows the account);
4. the browser is not sending Do Not Track;
5. the browser is not sending Global Privacy Control.

It is sent once, on `visibilitychange → hidden` / `pagehide`, or 2 minutes after the boot if the tab
is never hidden. Only a real dashboard boot produces a sample: public pages, the auth wall and the
embed routes never boot, so they send nothing. A refusal is not final — if consent is given before the
tab closes, the sample still goes out then.

## Operating it

- **Switch off server-side:** `NEXOW_RUM=0` (Worker variable). `POST /api/rum` then answers 204 and
  stores nothing; clients need no change. **Rate limit:** `NEXOW_RUM_RPM` (default 20/min per IP;
  body cap 2 KB).
- **Read it:** `public.perf_summary_daily`, service role only (SQL editor): per day, build, device
  class and boot kind — sample count, boot p50/p75/p95, and p75 of hydrate, mount, widgets, LCP, INP, CLS,
  plus mean long-task time. p75 is the figure Core Web Vitals are judged at; p95 is the slow tail.

  ```sql
  select * from public.perf_summary_daily
  where day > now() - interval '14 days' and device = 'phone'
  order by day desc, build desc;
  ```

- **Retention:** 90 days. The daily `docs:purge` task calls `purge_old_perf_samples` (7-day floor,
  bounded batches), alongside the tombstone purge.
- **Changing the contract:** add the field to `RumSample`/`parseRumSample`/`rumRow`, a column and
  `check` to a new migration, `buildSample` on the client, and this page and PRIVACY.md. The tests
  `test/server/rumSample.test.ts` and `test/utils/rum.test.ts` fail if the client and server disagree.

## Error reports

When something throws and nothing catches it, the app files an anonymous report, so a release that
breaks something on real devices is seen before anyone writes in. The server records its own
unexpected 5xx errors the same way. Same rules as the performance sample: no identity, a gate checked
on every send, an allow-list on the server, and a short retention.

### What a report contains

A beacon to `POST /api/errors` carries `v` (1), `build`, `device` and up to five `events`. Each event
becomes one row of `public.error_events` (migration 0200):

| Field | Meaning | Form |
|---|---|---|
| `build` | App version (`0.36.0`) | string, `[0-9A-Za-z.+_-]{1,40}` |
| `device` | `phone` / `tablet` / `desktop`, from pointer type + width; null for server rows | enum |
| `kind` | `vue` (a component, or a Nuxt app error), `window` (uncaught error), `rejection` (unhandled promise rejection), `server` (a 5xx the server threw) | enum |
| `message` | The error's name and message, **scrubbed** (below); server rows lead with the status, method and route shape (`500 POST /api/widgets/apps/:id/call: …`) | text, ≤ 300 chars, no control characters |
| `frames` | The app's own stack frames, top first, each `basename:line:col` (`Ab12Cd34.js:1:2345`) | text, ≤ 12 lines, ≤ 2 KB |
| `count` | How many times this fault happened in the session before the report left | 1–100 |
| `fingerprint` | 16 hex chars over kind + message (numbers flattened) + the top three frames; **computed by the server**, never taken from the client | text |

**Scrubbing.** `app/perf/errorScrub.ts` runs in the browser, and the server runs the same functions
again on whatever arrives, so a client that skipped the first pass changes nothing. It removes: URLs
(a script or stylesheet URL keeps only its file name; everything else becomes `<url>`), bare query
strings, email addresses, JWTs, `Bearer`/`Basic` credentials, `key=value` and `"key": "value"` secrets
(api key, token, secret, password, signature, mnemonic …), provider keys (`sk-…`, `sk_/pk_/rk_…`,
GitHub, GitLab, Slack, AWS, Google, Shopify, webhook secrets), UUIDs, Ethereum and Solana addresses,
hex runs of 16+ characters, base64 runs of 24+ characters that mix letters and digits, IP addresses,
home directories, any number of five or more digits, double- or back-quoted text other than a short
identifier (that is where `JSON.parse` quotes the body it choked on) and everything after a quote left
open, single-quoted text over 40 characters, and control characters. Scrubbing twice gives the same
result as scrubbing once.

**Frames.** Only frames whose URL starts with the app's own origin are kept — checked as a string
prefix, so a `blob:` module (whose URL embeds the origin) does not pass. A widget runs in an
opaque-origin sandbox (`about:srcdoc`), an extension on its own scheme, a CDN script on its own host:
none of their frames survive, and an error whose stack has frames but none of the app's is not
reported at all. Each kept frame is reduced to the file's basename, line and column: no host, no
directory, no query string. A basename is a bundled chunk name shared by every visitor of that build.

### What is never collected

No account or user id, email, IP address (the route never reads the caller's address), session id,
URL or path (server rows carry a route *shape* with every id-like segment replaced by `:id`, and no
query string), user-agent string, referrer, request headers or body, widget/workspace/prompt/connection
content, or anything from a widget's sandbox. A rejected object is never serialised: only its
`message` string is read. `parseErrorReport` (`server/utils/errorSample.ts`) builds every insert from
an allow-list, drops unknown fields, refuses a browser report that claims kind `server`, re-scrubs the
message, drops any frame line that is not `basename:line:col`, and clamps `count`. The table has CHECKs
on every column, RLS on with no policies, and every privilege revoked from the API roles.

### What is not reported

- chunk-load failures after a deploy (`Failed to fetch dynamically imported module` and kin) —
  `app/components/ui/PanelStack.vue` and `app/plugins/stale-build-reload.client.ts` already recover;
- `ResizeObserver loop …` noise, cross-origin `Script error.`, and `AbortError` (a cancelled request);
- an error with an HTTP status under 500 (a 404 page, a 401 from a fetch);
- a window `error` event that names a script outside the app's origin;
- on the server: any 4xx, and errors with no request behind them (a plugin failing at startup).

### When it is sent (and when it is not)

`app/plugins/errors.client.ts` listens to Nuxt's `vue:error` and `app:error` hooks, the app's
`errorHandler` (chained after any existing one, installed once Nuxt has dropped its boot-time
handler), and window `error` / `unhandledrejection`. Listening is local; **sending is gated on every
attempt** (`mayReportErrors`, `app/perf/errors.ts`): every condition of the performance sample above —
consent, not privacy mode, Settings → General → Performance data on, no Do Not Track, no Global Privacy
Control — **and** the AI mode is not private (bring-your-own-key). One switch covers both.

Reports wait 5 seconds after the first one so a burst leaves as one beacon, and anything still queued
goes on `visibilitychange → hidden` / `pagehide`. The same fault is counted, not re-sent: within a
session a fingerprint is reported once, with `count` saying how often it happened before it left. A
session sends at most **10** distinct reports, at most five per beacon, each beacon under 7 KB. A
refusal is not final: the queue is kept, and if the gate opens before the tab closes it is sent then.

Server rows are written by `server/plugins/errorCapture.ts` from Nitro's `error` hook, after the
response (via `waitUntil`), braked per isolate to one row per fingerprint per minute and 30 rows a
minute in all, so a database outage is not answered with a write per failed request.

### Operating it

- **Switch off server-side:** `NEXOW_ERRORS=0` (Worker variable). `POST /api/errors` then answers 204
  and stores nothing, and the server stops recording its own 5xx errors; clients need no change.
  **Rate limit:** `NEXOW_ERRORS_RPM` (default 30/min per IP; body cap 8 KB).
- **Before migration 0200 is applied** (deploys ship before migrations), inserts answer PGRST205 and
  are dropped silently; the purge task reports the missing function in its `errorEvents` field.
- **Read it:** `public.error_summary_daily`, service role only (SQL editor): per day, build, kind and
  fingerprint — `reports` (sessions that reported it), `occurrences` (sum of `count`), reports per
  device class, first/last seen, and the latest `message` and `frames`. A fingerprint that appears on a
  new build and not on the one before is a regression.

  ```sql
  select day, build, kind, reports, occurrences, message, frames
  from public.error_summary_daily
  where day > now() - interval '7 days'
  order by day desc, reports desc
  limit 50;
  ```

  To find the source line, open the build's chunk named in `frames` (or its source map) at that line
  and column.
- **Retention:** 30 days — a report is for fixing the build it came from. The daily `docs:purge` task
  calls `purge_old_error_events` (7-day floor, bounded batches), alongside the other purges.
- **Changing the contract:** the scrubber is `app/perf/errorScrub.ts` (one file, both halves); the
  allow-list is `parseErrorReport`/`errorRows`/`serverErrorRow`; a new column needs a migration with
  its `check`, and this page and PRIVACY.md. `test/utils/errors.test.ts` fails if the client builds
  something the server's allow-list refuses.
