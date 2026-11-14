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
When set_design is available, call it before file changes. Otherwise put the concise contract in a source comment before render(). This is a product summary, never a chain of thought. Infer reasonable defaults for simple requests; no mandatory planning conversation or confirmation.
Select the information that answers the question. Group related facts, label units and periods, show data age and failures, and put secondary details behind progressive disclosure. Avoid repeated cards, microscopic tables and numbers without context.
Respond to the actual container via ResizeObserver/container queries, not only the screen viewport. Verify narrow 280px and expanded layouts, long titles and 200% text: primary information and actions remain reachable, with intentional scrolling for detail. Support light/dark via ctx.theme and ctx.onThemeChange; do not hardcode a white page.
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
