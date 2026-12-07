import type { WidgetPerfProbe } from './stats/types'
import type { SmokeIssue } from './smokeTest'
export const RENDER_SCENARIOS = [
  { name: 'compact-light', width: 280, height: 360, dark: false, zoom: 1 },
  { name: 'compact-dark-large-text', width: 320, height: 480, dark: true, zoom: 2 },
  { name: 'expanded-light', width: 640, height: 480, dark: false, zoom: 1 },
] as const
/** Diagnostic evidence, not a model-generated claim of visual quality. */
export function renderIssues(probe: Pick<WidgetPerfProbe, 'rendered' | 'horizontalOverflow' | 'smallTargets' | 'lowContrast' | 'offThemeBg' | 'tinyText'>, scenario: string): SmokeIssue[] {
  const issues: SmokeIssue[] = []
  if (probe.rendered === false) issues.push({ code: 'blank-render', detail: `${scenario}: no visible content` })
  // Existing translated runtime-error heading; the detail records the exact finding.
  if (probe.horizontalOverflow) issues.push({ code: 'runtime-error', detail: `${scenario}: horizontal content overflow` })
  if (probe.smallTargets) issues.push({ code: 'runtime-error', detail: `${scenario}: ${probe.smallTargets} targets smaller than 24px` })
  if (probe.lowContrast) issues.push({ code: 'runtime-error', detail: `${scenario}: ${probe.lowContrast} text elements below 3:1 contrast — colour text with var(--nexow-text)/var(--nexow-muted), not fixed colours` })
  if (probe.tinyText) issues.push({ code: 'runtime-error', detail: `${scenario}: ${probe.tinyText} text elements under 11px — use at least 12px` })
  if (probe.offThemeBg) issues.push({ code: 'runtime-error', detail: `${scenario}: widget paints a full-bleed background that ignores the theme — leave it transparent or use var(--nexow-bg)` })
  return issues
}
