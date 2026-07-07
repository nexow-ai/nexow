// Right-click "what is this panel?" info card for the top-level side panels.
//
// Each panel wires its root <aside> to `onContextMenu` and renders a single
// <UiPanelInfoMenu :panel-id="…" />. Both call this composable with the same id, so
// they share one scoped slice of the app-wide overlay-menu state
// (useOverlayContextMenu) — meaning only one menu (panel info, canvas, tab, …) is
// ever open at a time, and inner sections that `.stop` their own right-click still
// win.
export function usePanelInfoMenu(panelId: MaybeRefOrGetter<string>) {
  const menu = useScopedOverlayContextMenu(() => `panel-info:${toValue(panelId)}`)

  function onContextMenu(e: MouseEvent) {
    menu.show(e.clientX, e.clientY)
  }

  return { ...menu, onContextMenu }
}
