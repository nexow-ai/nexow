// Canvas widget-interaction preferences (persisted to localStorage).
//   - resizeNeighbors: resizing a widget pushes adjacent widgets via the cascade
//                      engine (the original behaviour) instead of stopping at them.
// Read by the box components (WidgetBox / GroupBox) and toggled in Settings.
export function useWidgetBehavior() {
  const resizeNeighbors = usePersistedBooleanState('nexow-resize-neighbors', true)
  return { resizeNeighbors }
}
