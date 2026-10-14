# End-to-end performance suite (`test/perf/`)

A real Chrome driven over the DevTools protocol against a running Nexow. It measures what a
user feels and, for every red number, says **where** the time went. Zero dependencies: system
Chrome + Node's built-in WebSocket, same approach as `scripts/perf-audit.mjs`.

```
bun run test:perf:e2e                      # PERF_E2E=1 vitest run test/perf
PERF_URL=http://localhost:3100 PERF_BUDGET_SCALE=3 bun run test:perf:e2e   # against nuxt dev
```

Without `PERF_E2E=1` the browser suite is skipped, so `bun run test:ci` never needs a server or
Chrome. `animationContract.test.ts` is static and always runs.

## What it covers

| Scenario | Measures |
|---|---|
| cold load | FCP, LCP, CLS, TBT, time until the boot splash leaves, DOM/heap; median of `PERF_RUNS` fresh browsers |
| workspace | header → every widget frame mounted |
| panels | open + close of **every** header panel: input→paint, long tasks, dropped frames; slow ones get a second instrumented pass |
| churn | N open/close cycles → DOM nodes, listeners, JS heap after GC (leaks) |
| canvas | widget drag, widget resize, ctrl+wheel zoom |
| screens | tab switching |
| idle | main-thread busy %, running animations, ablation per animation |
| scaling | mount time, drag fps, idle cost at `PERF_WIDGETS` widget counts (1,6,12,24) |

Each gesture records frame deltas (rAF), long tasks, Event Timing (INP-style), and CDP
`Performance` deltas (script / layout / style ms and counts).

## Attribution — why a finding comes with a lead

* `profiled` — sampling CPU profile, charged to the nearest **app-owned** frame on each stack.
* `traced` — browser trace folded to *self time* (`UpdateLayoutTree`, `Layerize`, `Paint`, `TimerFire`, GC…). The JS profiler cannot see this; most idle/animation cost lives here.
* `animationCensus` — running animations, flagging those animating non-compositor properties.
* `animationCost` — pauses each animation in turn and reports the main-thread time it saves.

## Reading the numbers

* **Frame cadence is calibrated** on a blank page first (`vsyncMs`); "dropped" means 1.5× that.
* **GPU raster is on by default.** Headless software raster roughly doubles frame times
  (idle 33ms vs 17ms measured). `PERF_GPU=0` opts out.
* **Dev is not prod.** `nuxt dev` serves thousands of unbundled modules; use `PERF_BUDGET_SCALE=2-3`
  there, and judge load numbers from a production build (`nuxt build --preset bun`, serve
  `.output/server/index.mjs`). Don't measure while a build/other load is running — CPU contention
  moves every number.
* `idleCpuPct` uses CDP `TaskDuration` (renderer-wide); the trace slices are main-thread self time.
  Both are partial views; compare like with like across runs.

## Getting past the auth wall

0. **`PERF_EMAIL` / `PERF_PASSWORD`** — signs in through the real wall in each browser (works against a
   production build), clears the claim-username / bonus modals, then measures the *reloaded*
   (returning-user) boot. Use a throwaway account; a fresh one is seeded with the starter widgets.
1. **Signed-in profile** — `node scripts/perf-audit.mjs --login --profile .perf/profile`, then
   `PERF_PROFILE=.perf/profile`. Works against production. Scaling is skipped on a real account
   unless `PERF_ALLOW_SEED=1` (it would write screens into it).
2. **`nuxt dev` bypass** — the harness forces `setBootState('ready')` on the local-first stack and
   can seed screens with `createScreenWithWidgets`. Production bundles have neither, so a prod run
   without a profile measures the wall only.

Cookie consent is pre-granted (it gates the splash; consent is not what is measured).

## Output

`.perf/e2e-<label>.json` — every finding plus the raw gestures, traces and curves — and a console
table ending in a "BOTTLENECKS, worst first" list. `PERF_STRICT=1` fails the run on any BAD finding.
