export function useWidgetContextMenu(widgetId: string) {
  return useScopedOverlayContextMenu(`widget:${widgetId}`)
}
