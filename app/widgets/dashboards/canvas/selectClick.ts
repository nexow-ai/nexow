// Which press on a widget means "add this one to / take it out of the selection"
// rather than "focus it and start dragging".
//
// The platform's own convention for toggling ONE item in a set: ⌘-click on a Mac,
// Ctrl-click elsewhere — and Shift-click, which this canvas has always taken (there
// is no order to extend a range along on a free grid, so Shift toggles too).
//
// Ctrl-click on a Mac is deliberately NOT one: macOS turns it into a right-click, so
// it opens the widget's menu, and toggling under that menu would do two things at once.
// Alt/Option is left alone as well: it is the modifier desktop apps use for
// "duplicate while dragging", and nobody expects it to select.

interface ModifierPress {
  shiftKey: boolean
  metaKey: boolean
  ctrlKey: boolean
}

function isMacPlatform(): boolean {
  return typeof navigator !== 'undefined' && /Macintosh|Mac OS X|iPhone|iPad/.test(navigator.userAgent)
}

/** True when the press should toggle the widget in the multi-selection. */
export function isSelectToggleClick(e: ModifierPress, mac: boolean = isMacPlatform()): boolean {
  if (e.shiftKey) return true
  return mac ? e.metaKey : e.ctrlKey
}
