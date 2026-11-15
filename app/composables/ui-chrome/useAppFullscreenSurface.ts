import { onBeforeUnmount, watch, type Ref } from 'vue'

let surfaceSequence = 0
let releaseCurrentSurface: (() => void) | null = null
const LEASE = 'data-nexow-fullscreen-lease'

/** Fill the app viewport without moving/reloading a live sandbox. CSS leases
 * survive Vue updating an ancestor's ordinary inline transform while open. */
export function useAppFullscreenSurface(element: Ref<HTMLElement | null>, active: Ref<boolean>, exit: () => void) {
  let release = () => {}
  watch([element, active], ([el, on]) => {
    release()
    if (!el || !on || typeof window === 'undefined') return
    // A newly requested widget may acquire before the old widget's post-flush
    // watcher runs. Read the underlying ancestor styles, never the old lease.
    releaseCurrentSurface?.()
    const changes: { el: HTMLElement; token: string; previous: string | null }[] = []
    const important: { el: HTMLElement; property: string; value: string }[] = []
    const rules: string[] = []
    const style = document.createElement('style')
    const prefix = String(++surfaceSequence)
    for (let ancestor = el.parentElement; ancestor && ancestor !== document.body; ancestor = ancestor.parentElement) {
      const css = getComputedStyle(ancestor)
      const overrides: Record<string, string> = {}
      for (const property of ['transform', 'translate', 'rotate', 'scale', 'filter', 'backdrop-filter', 'perspective', 'contain']) {
        const value = css.getPropertyValue(property)
        if (value && value !== 'none') overrides[property] = 'none'
      }
      if (css.isolation === 'isolate') overrides.isolation = 'auto'
      if (css.willChange && css.willChange !== 'auto') overrides['will-change'] = 'auto'
      if (css.overflowX && css.overflowX !== 'visible') overrides['overflow-x'] = 'visible'
      if (css.overflowY && css.overflowY !== 'visible') overrides['overflow-y'] = 'visible'
      if (css.position && css.position !== 'static') overrides['z-index'] = '85'
      if (!Object.keys(overrides).length) continue
      // Transitions outrank !important and retain a fixed containing block while
      // a 500ms workspace slide is easing to transform:none.
      overrides['transition-property'] = 'none'
      for (const property of Object.keys(overrides)) {
        if (ancestor.style.getPropertyPriority(property) !== 'important') continue
        important.push({ el: ancestor, property, value: ancestor.style.getPropertyValue(property) })
        ancestor.style.removeProperty(property)
      }
      const token = prefix + '-' + changes.length
      changes.push({ el: ancestor, token, previous: ancestor.getAttribute(LEASE) })
      ancestor.setAttribute(LEASE, token)
      rules.push(`[${LEASE}="${token}"]{${Object.entries(overrides).map(([key, value]) => key + ':' + value + '!important').join(';')}}`)
    }
    style.textContent = rules.join('\n')
    document.head.append(style)
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // The app's generic Escape deselect handler prevents default first. An
      // actual open dialog/menu keeps first refusal over the fullscreen surface.
      if (event.defaultPrevented && [...document.querySelectorAll('[role="dialog"][aria-modal="true"],[role="menu"]')].some(overlay => overlay.getClientRects().length)) return
      event.preventDefault(); exit()
    }
    window.addEventListener('keydown', onKey)
    release = () => {
      window.removeEventListener('keydown', onKey)
      const restoreImportant = (change: typeof important[number]) => {
        if (!change.el.style.getPropertyValue(change.property)) change.el.style.setProperty(change.property, change.value, 'important')
      }
      important.filter(change => change.property !== 'transition-property').forEach(restoreImportant)
      style.textContent = changes.map(change => `[${LEASE}="${change.token}"]{transition-property:none!important}`).join('\n')
      for (const change of changes) {
        // Commit the current underlying geometry without animating the slide.
        void getComputedStyle(change.el).transform
        if (change.el.getAttribute(LEASE) !== change.token) continue
        if (change.previous === null) change.el.removeAttribute(LEASE)
        else change.el.setAttribute(LEASE, change.previous)
      }
      style.remove()
      important.filter(change => change.property === 'transition-property').forEach(restoreImportant)
      if (releaseCurrentSurface === release) releaseCurrentSurface = null
      release = () => {}
    }
    releaseCurrentSurface = release
  }, { flush: 'post' })
  onBeforeUnmount(() => release())
}
