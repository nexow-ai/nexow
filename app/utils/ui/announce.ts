// One polite live region for the whole app, for changes a screen reader can't
// see happen — a widget moved or resized by keyboard, a box closed. Created on
// first use (no component to mount), visually hidden, and debounced so holding
// an arrow key announces where the box ENDED, not every step on the way.

const QUIET_MS = 250
let region: HTMLElement | null = null
let timer: ReturnType<typeof setTimeout> | null = null

function ensureRegion(): HTMLElement {
  if (region?.isConnected) return region
  const el = document.createElement('div')
  el.setAttribute('role', 'status')
  el.setAttribute('aria-live', 'polite')
  el.setAttribute('aria-atomic', 'true')
  el.dataset.nexowAnnouncer = ''
  Object.assign(el.style, {
    position: 'absolute',
    width: '1px',
    height: '1px',
    margin: '-1px',
    padding: '0',
    border: '0',
    overflow: 'hidden',
    clip: 'rect(0 0 0 0)',
    whiteSpace: 'nowrap'
  })
  document.body.appendChild(el)
  region = el
  return el
}

/** Queue `message` for screen readers; a newer call within QUIET_MS replaces it. */
export function announce(message: string): void {
  if (typeof document === 'undefined' || !message) return
  const el = ensureRegion()
  if (timer) clearTimeout(timer)
  // Empty first: re-announcing identical text needs the region to change.
  el.textContent = ''
  timer = setTimeout(() => {
    timer = null
    el.textContent = message
  }, QUIET_MS)
}
