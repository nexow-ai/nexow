// Phone (tall 9:16 tiles) vs Desktop (wide 16:9 tiles) for the Discover mosaic.
// One device-wide choice shared by every grid on screen. Until the viewer picks, the
// default follows the room the grid has: a wide sheet starts on Desktop, the narrow
// side panel on Phone. Storage may be blocked, so every access is guarded.

export type PostShape = 'phone' | 'desktop'

const KEY = 'nexow-community-post-shape'
/** Width (px) from which an unchosen grid defaults to Desktop. */
export const DESKTOP_DEFAULT_MIN_PX = 1100
/** Width (px) from which a host that names the choice in its own toolbar offers it
 *  (CommunityDiscoverToolbar) — and under which its grid stays on Phone. */
export const SHAPE_CHOICE_MIN_PX = 560

const chosen = ref<PostShape | null>(null)
let loaded = false

function load() {
  if (loaded || typeof localStorage === 'undefined') return
  loaded = true
  try {
    const v = localStorage.getItem(KEY)
    if (v === 'phone' || v === 'desktop') chosen.value = v
  } catch { /* blocked: stay on the width default */ }
}

export function useCommunityPostShape(width?: Ref<number>) {
  onMounted(load)
  const shape = computed<PostShape>(() =>
    chosen.value ?? ((width?.value ?? 0) >= DESKTOP_DEFAULT_MIN_PX ? 'desktop' : 'phone')
  )
  function setShape(next: PostShape) {
    chosen.value = next
    try { localStorage.setItem(KEY, next) } catch { /* not persisted */ }
  }
  return { shape, setShape }
}
