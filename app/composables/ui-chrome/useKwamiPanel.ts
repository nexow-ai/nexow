// Blob settings and the opener for Kwami — the 3D companion from the npm `kwami`
// library, rendered live and configured from the Copilot panel's Kwami tab. It was
// a top-level side panel until 2026-11-01, when its header button moved inside the
// Copilot; the composable kept its name and API so the body, the deep links and the
// `toggle-kwami` shortcut don't have to know where it is hosted.
//
// Whether it is SHOWING is the Copilot's open flag + tab (no flag of its own). The
// blob CONFIG is a per-account preference (the look of your companion should
// follow you to another device), so it lives in localStorage and rides the settings
// sync (see SETTINGS_DOC_KEYS in ~/sync/docTypes).
//
// Nothing here imports `kwami` at runtime, only its types through ~/kwami/blobConfig
// — this composable is reachable from the header strip and the deep links, i.e. the
// entry chunk, and one runtime import would drag three.js in with it. The library is
// loaded once, dynamically, by KwamiBody. See the header of ~/kwami/blobConfig.

import {
  DEFAULT_BLOB_CONFIG, sanitizeBlobConfig, type KwamiBlobConfig
} from '~/kwami/blobConfig'
import { reloadPersistedJsonState } from '~/composables/ui-chrome/usePersistedState'

export const KWAMI_ICON = 'i-lucide-orbit'

export const KWAMI_CONFIG_KEY = 'nexow-kwami-blob'

/** Permissive on purpose — anything object-shaped is handed to sanitizeBlobConfig,
 *  which fills the gaps key by key. A stricter guard here would reset someone's
 *  whole blob the first time a release adds a knob to the config. */
function isObjectLike(v: unknown): v is KwamiBlobConfig {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

let _normalized = false

export function useKwamiPanel() {
  const { copilotOpen, copilotTab } = useCopilotPanel()

  const showing = () => copilotOpen.value && copilotTab.value === 'kwami'

  /** True while the Copilot is open on its Kwami tab. Writable so a toggle reads
   *  naturally: true opens it there; false closes the Copilot, but only when it is
   *  showing Kwami — never someone's chat. */
  const kwamiOpen = computed<boolean>({
    get: showing,
    set: (open) => {
      if (open) openKwami()
      else if (showing()) copilotOpen.value = false
    }
  })

  const blobConfig = usePersistedJsonState<KwamiBlobConfig>(
    KWAMI_CONFIG_KEY,
    () => structuredClone(DEFAULT_BLOB_CONFIG),
    isObjectLike
  )

  // Restored/synced records are clamped ONCE per session, right after the state
  // binds — the renderer must never be handed an out-of-range uniform, and doing it
  // here means every consumer below can treat the ref as already well-formed.
  if (import.meta.client && !_normalized) {
    _normalized = true
    blobConfig.value = sanitizeBlobConfig(blobConfig.value)
  }

  /** Replace the whole config (a preset, a randomize, an import). */
  function setBlob(next: unknown) {
    blobConfig.value = sanitizeBlobConfig(next)
  }

  /** Merge a partial change (one slider, one color) into the config. */
  function patchBlob(patch: Partial<KwamiBlobConfig>) {
    blobConfig.value = sanitizeBlobConfig({ ...blobConfig.value, ...patch })
  }

  function resetBlob() {
    blobConfig.value = structuredClone(DEFAULT_BLOB_CONFIG)
  }

  function openKwami() {
    copilotTab.value = 'kwami'
    copilotOpen.value = true
  }

  return { kwamiOpen, openKwami, blobConfig, setBlob, patchBlob, resetBlob }
}

/** Adopt the newly-active account's blob on an in-place account switch. The config
 *  is a SYNCED per-account preference (SETTINGS_DOC_KEYS), so leaving it alone would
 *  leave the previous account's companion on screen — the same reason
 *  rehydrateWorkspace reloads appearance and shortcut overrides.
 *
 *  Re-clamps after the read: the once-per-session normalize above has already fired
 *  by the time anyone can switch accounts, so the adopted record would otherwise
 *  reach the renderer unsanitized. */
export function reloadKwamiBlob() {
  reloadPersistedJsonState<KwamiBlobConfig>(
    KWAMI_CONFIG_KEY,
    () => structuredClone(DEFAULT_BLOB_CONFIG),
    isObjectLike
  )
  const state = useState<KwamiBlobConfig>(KWAMI_CONFIG_KEY)
  state.value = sanitizeBlobConfig(state.value)
}
