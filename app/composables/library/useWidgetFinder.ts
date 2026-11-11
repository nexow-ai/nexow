// Whether "Find a widget" (⌘K / Ctrl+K) is open. Shared state, so the
// shortcut, a header button and the palette itself agree.
export function useWidgetFinderOpen() {
  return useState<boolean>('nexow-widget-finder-open', () => false)
}
