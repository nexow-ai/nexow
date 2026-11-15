import type { WidgetPerfProbe } from './stats/types'
import type { SmokeIssue } from './smokeTest'
export const RENDER_SCENARIOS = [
  { name: 'compact-light', width: 280, height: 360, dark: false, zoom: 1 },
  { name: 'compact-dark-large-text', width: 320, height: 480, dark: true, zoom: 2 },
  { name: 'expanded-light', width: 640, height: 480, dark: false, zoom: 1 },
] as const
/** Diagnostic evidence, not a model-generated claim of visual quality. */
export function renderIssues(probe: Pick<WidgetPerfProbe, 'rendered' | 'horizontalOverflow' | 'smallTargets'>, scenario: string): SmokeIssue[] {
  const issues: SmokeIssue[] = []
  if (probe.rendered === false) issues.push({ code: 'blank-render', detail: `${scenario}: no visible content` })
  // Existing translated runtime-error heading; the detail records the exact finding.
  if (probe.horizontalOverflow) issues.push({ code: 'runtime-error', detail: `${scenario}: horizontal content overflow` })
  if (probe.smallTargets) issues.push({ code: 'runtime-error', detail: `${scenario}: ${probe.smallTargets} targets smaller than 24px` })
  return issues
}
