// Settings → General → "Performance data": whether this account sends anonymous performance
// samples (boot timings, Core Web Vitals, device buckets — see docs/performance-telemetry.md).
//
// On by default, but nothing is sent until the first-run cookie notice has been accepted, and
// never in privacy mode or with Do Not Track / Global Privacy Control set (app/perf/rum.ts
// `mayCollect` checks all of them). Replicated as a settings doc (SETTINGS_DOC_KEYS), so turning
// it off once turns it off on every device the account signs in to.
export function useSharePerformance() {
  const sharePerformance = usePersistedBooleanState('nexow-share-performance', true)
  return { sharePerformance }
}
