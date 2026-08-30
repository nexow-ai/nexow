// Which side panel is currently MAXIMIZED — the one panel (at most) rendered as a
// centred 90% × 90% sheet over the app instead of as a column in the strip
// (full-bleed on phones). See `.chrome-panel-expanded` in assets/css/main.css for
// the geometry and PanelStack for the backdrop + Escape handling.
//
// Expanding is a REPOSITION, never a remount: the panel's own DOM stays exactly
// where it is in the stack and only its inner column is lifted to fixed
// positioning. That is deliberate — panels are mounted once and never torn down
// (see PanelStack's header), and re-parenting one would reload every iframe it
// hosts and throw away scroll positions, editor drafts and streaming chats.
//
// Not persisted: a maximized panel is a modal, and a reload should land back on
// the normal strip rather than on a sheet nobody asked for.
export function usePanelExpand() {
  // Panel id from PANEL_ACTIONS, or null when every panel is a normal column.
  const expandedPanelId = useState<string | null>('nexow-panels-expanded', () => null)

  function isPanelExpanded(id: string): boolean {
    return expandedPanelId.value === id
  }

  /** Maximize `id`, or restore it when it is already the maximized one. */
  function togglePanelExpanded(id: string): void {
    expandedPanelId.value = expandedPanelId.value === id ? null : id
  }

  function collapsePanel(): void {
    expandedPanelId.value = null
  }

  return { expandedPanelId, isPanelExpanded, togglePanelExpanded, collapsePanel }
}
