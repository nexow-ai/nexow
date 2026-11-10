// Which Kwami avatar is on stage, the non-blob looks and the stage scene.
//
// A per-account preference synced through SETTINGS_DOC_KEYS, like the blob. Nothing here
// imports `kwami` at runtime (see the header of useKwamiPanel).

import { reloadPersistedJsonState } from '~/composables/ui-chrome/usePersistedState'
import {
  AVATAR_CONFIG_KEY,
  defaultAvatarConfig,
  sanitizeAvatarConfig,
  sanitizeScene,
  type KwamiAvatarConfig,
  type KwamiRendererId,
  type KwamiScene
} from '~/kwami/avatarConfig'
import { defaultLook, sanitizeLook, type Look, type LookRendererId } from '~/kwami/looks'

function isObjectLike(v: unknown): v is KwamiAvatarConfig {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

let _normalized = false

export function useKwamiAvatar() {
  const avatarConfig = usePersistedJsonState<KwamiAvatarConfig>(AVATAR_CONFIG_KEY, defaultAvatarConfig, isObjectLike)

  if (import.meta.client && !_normalized) {
    _normalized = true
    avatarConfig.value = sanitizeAvatarConfig(avatarConfig.value)
  }

  const renderer = computed(() => avatarConfig.value.renderer)

  function setRenderer(id: KwamiRendererId) {
    if (avatarConfig.value.renderer === id) return
    avatarConfig.value = sanitizeAvatarConfig({ ...avatarConfig.value, renderer: id })
  }

  function setLook(id: LookRendererId, look: Look) {
    avatarConfig.value = { ...avatarConfig.value, looks: { ...avatarConfig.value.looks, [id]: sanitizeLook(id, look) } }
  }

  function patchLook(id: LookRendererId, patch: Look) {
    setLook(id, { ...avatarConfig.value.looks[id], ...patch })
  }

  function resetLook(id: LookRendererId) {
    setLook(id, defaultLook(id))
  }

  function patchScene(patch: Partial<KwamiScene>) {
    avatarConfig.value = { ...avatarConfig.value, scene: sanitizeScene({ ...avatarConfig.value.scene, ...patch }) }
  }

  return { avatarConfig, renderer, setRenderer, setLook, patchLook, resetLook, patchScene }
}

/** Adopt the newly-active account's avatar on an in-place account switch. */
export function reloadKwamiAvatar() {
  reloadPersistedJsonState<KwamiAvatarConfig>(AVATAR_CONFIG_KEY, defaultAvatarConfig, isObjectLike)
  const state = useState<KwamiAvatarConfig>(AVATAR_CONFIG_KEY)
  state.value = sanitizeAvatarConfig(state.value)
}
