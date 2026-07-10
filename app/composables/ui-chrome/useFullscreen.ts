// Browser fullscreen for the app root. Toggled from chrome context menus and F11.

let _initialized = false

export function useFullscreen() {
  const active = useState<boolean>('nexow-fullscreen', () => false)

  function sync() {
    if (!import.meta.client) return
    active.value = !!document.fullscreenElement
  }

  if (import.meta.client && !_initialized) {
    _initialized = true
    sync()
    document.addEventListener('fullscreenchange', sync)
  }

  async function toggle() {
    if (!import.meta.client) return
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await document.documentElement.requestFullscreen()
    }
    catch {}
  }

  return { active, toggle, sync }
}
