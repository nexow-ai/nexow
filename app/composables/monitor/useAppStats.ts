// useAppStats — the shared home of Settings → Performance's app-level samples.
//
// Mirrors useWidgetStats' live half: a ring of 1s samples in useState so any
// reader (the panel body, a future toolbar chip) sees the same series. No
// persistence on purpose — this is a glance-at-it-now meter, and per-minute
// history of the whole app is a different feature than "what is it doing right
// now". The probe itself (observers, rAF loop, heartbeat) lives in
// ~/monitor/appStats and runs ONLY while something holds the sampler: the
// panel body starts it on mount and releases it on unmount, so a user who
// never opens Monitor pays nothing at boot (the PanelStack warm-up gotcha).
import { createAppStatsProbe, type AppStatsProbe, type AppStatsSample } from '~/monitor/appStats'

/** 3 minutes of 1s samples — same cap as the widget live rings. */
const RING_CAP = 180
const SAMPLE_MS = 1000

// Module-level singleton: the panel mounts once, but refcount anyway so a second
// holder (expanded sheet is the same instance; a future reader isn't) can't
// double-start or early-stop the probe.
let probe: AppStatsProbe | null = null
let timer: ReturnType<typeof setInterval> | null = null
let holders = 0

export function useAppStats() {
  const live = useState<AppStatsSample[]>('nexow-app-stats-live', () => [])

  function tick() {
    if (!probe) return
    const sample = probe.read()
    // Replace-the-array writes, like useWidgetStats: a pushed-into array is
    // where useState reactivity goes to die.
    const ring = [...live.value, sample]
    if (ring.length > RING_CAP) ring.splice(0, ring.length - RING_CAP)
    live.value = ring
  }

  /** Begin sampling (idempotent per holder). Client-only — the probe touches
   *  window/document at construction. */
  function start() {
    if (!import.meta.client) return
    holders++
    if (probe) return
    probe = createAppStatsProbe()
    // First sample after one full window — a read at 0ms would be all zeros.
    timer = setInterval(tick, SAMPLE_MS)
  }

  /** Release one hold; the last one out stops the probe. The ring is kept so
   *  reopening the panel shows the last session's tail instead of a blank. */
  function stop() {
    holders = Math.max(0, holders - 1)
    if (holders > 0) return
    if (timer) { clearInterval(timer); timer = null }
    probe?.dispose()
    probe = null
  }

  const latest = computed<AppStatsSample | null>(() =>
    live.value.length ? live.value[live.value.length - 1]! : null
  )

  return { live, latest, start, stop }
}
