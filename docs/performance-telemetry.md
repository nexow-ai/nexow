# Anonymous performance telemetry

One anonymous sample per session, sent when the tab is hidden, so a slow load shows up on real
devices and not only on the machine that built it. This page is the exact contract: what is
collected, what never is, when it is sent, how to switch it off, and how to read it.

The user-facing description is in `docs/PRIVACY.md` ("Anonymous performance data"). If you change
what is collected, change both, and `server/utils/rumSample.ts` (the allow-list) with them.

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
