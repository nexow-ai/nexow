/** A short product contract, shared by browser and server generation. */
export const DESIGN_FIELDS = ['purpose', 'question', 'primary', 'secondary', 'action', 'sources', 'units', 'period', 'freshness', 'compact', 'expanded', 'states', 'preservation', 'accessibility'] as const
export type WidgetDesign = Record<typeof DESIGN_FIELDS[number], string>
export function parseWidgetDesign(input: Record<string, unknown>): WidgetDesign | null {
  const result = {} as WidgetDesign
  for (const field of DESIGN_FIELDS) {
    const value = input[field]
    if (typeof value !== 'string' || !value.trim() || value.length > 400) return null
    result[field] = value.trim()
  }
  return result
}
export function designSummary(design: WidgetDesign): string {
  return `Design: ${design.purpose}\nPriority: ${design.primary}\nAction: ${design.action}\nCompact: ${design.compact}\nExpanded: ${design.expanded}\nFreshness: ${design.freshness}\nStates: ${design.states}\nPreserve: ${design.preservation}\nAccessibility: ${design.accessibility}`
}
export const WIDGET_DESIGN_PROMPT = `DESIGN BEFORE CODE
Before writing a new widget or changing its layout, establish a short design contract: purpose, the question it answers, primary information, secondary details, one primary action (or "read only"), verified sources, units, period, freshness/stale-data rules, compact and expanded layouts, loading/empty/error/offline states, data/configuration preservation, and accessibility.
When set_design is available, call it before the first file of a new widget or before redesigning an existing layout. NEVER for a fix, a tweak or an addition to a widget that already has its design: go straight to the edit. Otherwise put the concise contract in a source comment before render(). This is a product summary, never a chain of thought. Infer reasonable defaults for simple requests; no mandatory planning conversation or confirmation.
Select the information that answers the question. Group related facts, label units and periods, show data age and failures, and put secondary details behind progressive disclosure. Avoid repeated cards, microscopic tables and numbers without context.
Respond to the actual container via ResizeObserver/container queries, not only the screen viewport. Verify narrow 280px and expanded layouts, long titles and 200% text: primary information and actions remain reachable, with intentional scrolling for detail. Support light/dark via ctx.theme and ctx.onThemeChange; do not hardcode a white page.
VISUAL STYLE — the widget must look native to the user's theme and polished by default:
- TEXT IS READ AT ARM'S LENGTH on a dashboard: 13-14px for content, 12px for labels and secondary text, never under 12px (chart axis labels may be 11px). When it does not fit, show less, wrap, or let a table scroll inside its own container; never shrink the type.
- Colour DOM/CSS ONLY with the frame's theme variables, never hard-coded hex: var(--nexow-text), var(--nexow-muted) (secondary text), var(--nexow-accent), var(--nexow-accent-soft) (tinted backgrounds), var(--nexow-surface) / var(--nexow-surface-hover) (subtle panels, rows, chips), var(--nexow-border), var(--nexow-up), var(--nexow-down), var(--nexow-bg), var(--nexow-radius), var(--nexow-font), var(--nexow-mono). They follow the user's light/dark theme and accent live. Canvas/chart libraries that cannot read CSS take ctx.theme.colors and repaint in ctx.onThemeChange.
- The frame already styles native button, input, select, textarea, table, headings and links to the theme. Use them plainly (button[data-variant=primary] for the one primary action) and only adjust layout; never strip them back to browser defaults or rebuild a dropdown by hand.
- The page background is transparent: the host's widget card is the surface. Never paint a full-bleed body/root background, and never nest the whole widget in another bordered card.
- Spacing on a 4px scale (4/8/12/16/24). Hierarchy through size, weight and var(--nexow-muted), not extra colours. One accent, used sparingly for the key value or action; up/down only for gains/losses. Numbers use font-variant-numeric: tabular-nums. One hero element (a headline metric or chart) per widget, details secondary.
- Subtle motion only (transitions under 200ms). No emoji as icons (use inline SVG with stroke="currentColor"), no gradients or shadows that fight the theme, no external fonts.
- Ready-made nx-* classes (themed, zero specificity, so your own styles still win) — compose with these before writing custom CSS:
  layout: nx-stack (vertical, 8px gap), nx-row (horizontal, centred, 8px gap), nx-between, nx-wrap, nx-grow (fills remaining space), nx-scroll, nx-pad (12px);
  text: nx-label (small muted caption), nx-stat (headline number), nx-muted, nx-small, nx-num (tabular figures), nx-truncate;
  pieces: nx-card (subtle panel — for sub-sections, never around the whole widget), nx-delta + up/down (gain/loss pill), nx-chip (+ aria-pressed="true" for the selected filter), nx-list (rows with dividers: one child per row), nx-empty (centred empty/error state), nx-skeleton (loading shimmer; give it a width/height).
- Reference shape for a typical data widget (copy the STRUCTURE and restraint, not the content):
    ctx.mount.innerHTML =
      '<div class="nx-stack nx-pad" style="height:100%">' +
        '<div class="nx-row nx-between"><span class="nx-label nx-truncate">Revenue · last 30 days</span>' +
          '<div class="nx-row"><button class="nx-chip" aria-pressed="true">30D</button><button class="nx-chip">90D</button></div></div>' +
        '<div class="nx-row" style="align-items:baseline"><span class="nx-stat" data-value><span class="nx-skeleton" style="display:inline-block;width:7em;height:1em"></span></span>' +
          '<span class="nx-delta up" data-delta></span></div>' +
        '<div class="nx-grow" data-chart></div>' +
        '<span class="nx-label" data-age></span>' +
      '</div>'
  then fill data-value/data-delta via textContent (toggle up/down on the delta), draw the chart into data-chart with themed options, and show "Updated 2m ago" in data-age. On failure render '<div class="nx-empty"><strong>Couldn\'t load revenue</strong><span class="nx-small">reason · Retry</span></div>' instead of a blank box.
Provide visible loading, empty, error, offline and stale-data states. Keep the last valid useful data and its original timestamp on transient errors; distinguish an authoritative empty result from a failed fetch. When improving an existing widget, inspect its code and state contract first. Keep its functionality, data keys, configuration and storage schema unless the requested change explicitly requires migration; migrate without discarding existing values. Preserve useful filters, selections and drafts with ctx.state/ctx.setState or ctx.store; never persist passwords, credentials or payment fields. Clean up subscriptions and listeners. Use ctx.onPause/onResume for idempotent data refresh only, never submit or replay mutations on resume.
Use ctx.glance for a concise native home-screen summary when appropriate. Native iOS scheduling is best effort: display source timestamps in the widget and use the existing ctx.glance staleAfter field for native freshness. Never invent timestamp fields on the glance payload or promise continuous execution or exact refresh intervals.
Validate rendering and resume with the available runtime tools. Automatic correction must reuse the existing single-repair budget; never trigger recursive repairs or unbounded model calls.`

/** A resumed turn may reuse its own validated design, never a prior chat turn or an unrelated tool result. */
export function hasRecordedWidgetDesign(tail: readonly unknown[]): boolean {
  const calls = new Set<string>()
  for (const message of tail) {
    const content = (message as { content?: unknown })?.content
    if (!Array.isArray(content)) continue
    for (const block of content) {
      if (block?.type === 'tool_use' && block.name === 'set_design' && typeof block.id === 'string' && block.input && parseWidgetDesign(block.input)) calls.add(block.id)
      if (block?.type === 'tool_result' && calls.has(block.tool_use_id) && !block.is_error && typeof block.content === 'string' && block.content.startsWith('Design: ')) return true
    }
  }
  return false
}
