// Auto-repair policy — whether a runtime error entitles the app to spend ONE
// automatic chat turn fixing the widget, with no user action. Pure module state
// (no Vue, no Nuxt) so the decision is unit-testable and shared by every surface
// that renders a widget.
//
// WHY. The self-repair context (knownIssues) already feeds runtime errors into
// the NEXT chat turn — but only when the user sends one. A widget that crashes
// seconds after its build stays broken until the user notices, reopens the
// composer and types "it's broken". This closes that last gap: the build is
// marked here, the runtime host reports errors here, and when a crash hits the
// JUST-BUILT version the host fires one repair turn automatically.
//
// The spend is deliberately hard-bounded, because an automatic turn is the app
// spending the user's credits/key:
//   - only the version an AI build just produced (a crash in an old version the
//     user restored, or in hand-edited code, never qualifies);
//   - only within AUTO_REPAIR_WINDOW_MS of the build (a crash an hour later is
//     new information for the user, not an obvious build defect);
//   - once per version, and a version built BY an auto-repair turn is itself
//     ineligible — so one user build can trigger at most one automatic follow-up,
//     never a chain of the model paying itself to keep failing.

export const AUTO_REPAIR_WINDOW_MS = 45_000

/** How much of the runtime error rides into the repair prompt. */
const MAX_ERROR_CHARS = 600

interface BuildMark {
  versionId: string
  at: number
  /** True when this version was itself produced by an auto-repair turn. */
  auto: boolean
}

// Per-widget bookkeeping. Session-scoped on purpose: after a reload nothing is
// marked, so a crash then simply falls back to the existing knownIssues path.
const marks = new Map<string, BuildMark>()
const attempted = new Map<string, Set<string>>()

/** Record that an AI build just produced (and activated) this version. Called by
 *  the version store for BOTH build paths — one-shot generation and chat's
 *  commitGeneratedCode — with `auto` marking versions an auto-repair turn built. */
export function markAiBuild(widgetId: string, versionId: string, opts?: { auto?: boolean; at?: number }): void {
  marks.set(widgetId, { versionId, at: opts?.at ?? Date.now(), auto: !!opts?.auto })
}

/**
 * One atomic check-and-claim per (widget, version): true exactly once, when a
 * runtime error in `versionId` qualifies for an automatic repair turn. The claim
 * is recorded even though the turn may still no-op downstream (composer busy,
 * background build) — an ambiguous situation forfeits the attempt rather than
 * retrying into a double spend.
 */
export function claimAutoRepair(widgetId: string, versionId: string, at = Date.now()): boolean {
  if (!autoRepairEligible(widgetId, versionId, at)) return false
  const done = attempted.get(widgetId) ?? new Set<string>()
  done.add(versionId)
  attempted.set(widgetId, done)
  return true
}

/** The same entitlement test as claimAutoRepair, WITHOUT claiming — so a host can skip
 *  costly diagnostics (the render audit) for versions that could never be repaired. */
export function autoRepairEligible(widgetId: string, versionId: string, at = Date.now()): boolean {
  const mark = marks.get(widgetId)
  if (!mark || mark.versionId !== versionId || mark.auto) return false
  if (at - mark.at > AUTO_REPAIR_WINDOW_MS) return false
  return !attempted.get(widgetId)?.has(versionId)
}

/** What of a live render audit is worth an automatic turn: a full-bleed background that
 *  fights the theme, or enough unreadable text that it is not one muted caption. Kept
 *  stricter than the publish warnings — this one spends the user's credits. */
export const THEME_REPAIR_MIN_LOW_CONTRAST = 3
export function themeRepairFindings(probe: { lowContrast?: number; offThemeBg?: boolean }, dark: boolean): string[] {
  const mode = dark ? 'dark' : 'light'
  const out: string[] = []
  if (probe.offThemeBg) out.push(`In the user's ${mode} theme the widget paints a full-bleed background of the opposite brightness.`)
  if ((probe.lowContrast ?? 0) >= THEME_REPAIR_MIN_LOW_CONTRAST) out.push(`In the user's ${mode} theme ${probe.lowContrast} text elements are below 3:1 contrast against what is behind them.`)
  return out
}

/** The auto-repair turn for an off-theme render (see themeRepairFindings). */
export function themeRepairPrompt(findings: readonly string[]): string {
  return (
    'Auto-fix: the widget you just built renders off-theme:\n' +
    findings.map((f) => '- ' + f).join('\n') + '\n' +
    "Restyle it to follow the user's theme: colour DOM with the frame's CSS variables (var(--nexow-text), var(--nexow-muted), " +
    'var(--nexow-surface), var(--nexow-border), var(--nexow-accent)…), keep the page background transparent, and pass ' +
    'ctx.theme.colors to canvas/chart libraries. Change styling only: keep behaviour, data and layout.'
  )
}

/** The message an auto-repair turn sends — worded as the app reporting a defect,
 *  and instructing the agent to verify (probe) rather than guess a second time. */
export function autoRepairPrompt(error: string): string {
  const detail = error.trim().slice(0, MAX_ERROR_CHARS)
  return (
    'Auto-fix: the widget you just built crashed at runtime with this error:\n' +
    `${detail}\n` +
    'Diagnose and fix it. If the failure involves a data endpoint, probe it before rewriting. ' +
    "Keep everything that already works and do not change the widget's scope."
  )
}

/** Drop a widget's bookkeeping (widget removed). */
export function clearAutoRepair(widgetId: string): void {
  marks.delete(widgetId)
  attempted.delete(widgetId)
}

/** Test hook. */
export function __resetAutoRepair(): void {
  marks.clear()
  attempted.clear()
}
