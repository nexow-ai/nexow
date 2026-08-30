// Coarse pre-clamp, in the CURSOR's space (x/y stay client px — UiContextMenu
// converts once, when it places the measured panel). The 184x96 reserve is a
// layout-px guess at the panel, so it scales with the UI zoom to match.
function clampMenuPosition(clientX: number, clientY: number, zoom: number) {
  const vw = window.innerWidth
  const vh = window.innerHeight
  return {
    x: Math.min(clientX, vw - 184 * zoom),
    y: Math.min(clientY, vh - 96 * zoom)
  }
}

// Shared overlay context menu state — only one menu (widget, canvas, tab, …) open
// at a time. Backed by WidgetContextMenu's full-screen dismiss layer.
export function useOverlayContextMenu() {
  const openKey = useState<string | null>('overlay-context-menu', () => null)
  const x = useState('overlay-context-menu-x', () => 0)
  const y = useState('overlay-context-menu-y', () => 0)
  const uiZoom = useUiZoomFactor()

  function show(key: string, clientX: number, clientY: number) {
    const p = clampMenuPosition(clientX, clientY, uiZoom.value)
    x.value = p.x
    y.value = p.y
    openKey.value = key
  }

  function close() {
    openKey.value = null
  }

  return { openKey, x, y, show, close }
}

export function useScopedOverlayContextMenu(key: MaybeRefOrGetter<string>) {
  const menu = useOverlayContextMenu()
  const scope = computed(() => toValue(key))

  const open = computed({
    get: () => menu.openKey.value === scope.value,
    set: (value: boolean) => {
      if (!value && menu.openKey.value === scope.value) menu.close()
    }
  })

  function show(clientX: number, clientY: number) {
    menu.show(scope.value, clientX, clientY)
  }

  function close() {
    if (menu.openKey.value === scope.value) menu.close()
  }

  return { open, x: menu.x, y: menu.y, show, close }
}
