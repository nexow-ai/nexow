// Bumped after a publish/post stamps origin onto a live widget, so header
// listing/community links refresh without remounting the box.

export function useWidgetOriginTick() {
  return useState('nexow-widget-origin-tick', () => 0)
}

export function bumpWidgetOriginTick() {
  useWidgetOriginTick().value++
}
