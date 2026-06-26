// Visibility of the workspace rail (the far-left strip under the header). The
// user hides/shows it from the header's right-click menu, exactly like the
// toolbar's show/hide actions. Visibility persists across reloads.
//
// Persistence mirrors useToolbar: useState + a module-level guard + a
// localStorage load on the client + a watch that writes back.

const STORAGE_KEY = 'nexow-workspace-rail-open'
let _initialized = false

export function useWorkspaceRail() {
  const railOpen = useState<boolean>(STORAGE_KEY, () => true)

  if (import.meta.client && !_initialized) {
    _initialized = true
    try {
      const saved = localStorage.getItem(STORAGE_KEY)
      if (saved != null) railOpen.value = saved === 'true'
    } catch {}

    watch(railOpen, (v) => {
      try {
        localStorage.setItem(STORAGE_KEY, String(v))
      } catch {}
    })
  }

  function toggleRail() {
    railOpen.value = !railOpen.value
  }

  return { railOpen, toggleRail }
}
