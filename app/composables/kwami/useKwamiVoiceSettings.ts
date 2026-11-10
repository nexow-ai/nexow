// Kwami's voice settings — engine, voice/persona, language, reply speed, mode, soul.
//
// A per-account preference (your companion should SOUND the same on your other
// device), so it lives in localStorage and rides the settings sync — the key is in
// SETTINGS_DOC_KEYS (~/sync/docTypes). Clamped once per session after binding, and
// on every write, by ~/kwami/voice/voiceSettings.

import { reloadPersistedJsonState } from '~/composables/ui-chrome/usePersistedState'
import { sanitizeSoul, type KwamiSoul } from '~/kwami/voice/soul'
import type { VoicePersonaId } from '~/kwami/voice/voicePersonas'
import {
  DEFAULT_VOICE_SETTINGS,
  sanitizeVoiceSettings,
  VOICE_SETTINGS_KEY,
  withPersona,
  withVoiceEdit,
  type KwamiVoiceSettings
} from '~/kwami/voice/voiceSettings'

function isObjectLike(v: unknown): v is KwamiVoiceSettings {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

const fresh = () => structuredClone(DEFAULT_VOICE_SETTINGS)

let _normalized = false

export function useKwamiVoiceSettings() {
  const voiceSettings = usePersistedJsonState<KwamiVoiceSettings>(VOICE_SETTINGS_KEY, fresh, isObjectLike)

  if (import.meta.client && !_normalized) {
    _normalized = true
    voiceSettings.value = sanitizeVoiceSettings(voiceSettings.value)
  }

  function patchVoice(patch: Partial<KwamiVoiceSettings>) {
    voiceSettings.value = sanitizeVoiceSettings({ ...voiceSettings.value, ...patch })
  }

  function setPersona(id: VoicePersonaId) {
    voiceSettings.value = withPersona(sanitizeVoiceSettings(voiceSettings.value), id)
  }

  /** A hand edit to voice / speed / delivery (drops the persona to `custom` when it no longer matches). */
  function editVoice(patch: Partial<Pick<KwamiVoiceSettings, 'voice' | 'speed' | 'instructions'>>) {
    voiceSettings.value = withVoiceEdit(sanitizeVoiceSettings(voiceSettings.value), patch)
  }

  function setSoul(soul: KwamiSoul) {
    patchVoice({ soul: sanitizeSoul(soul) })
  }

  function patchSoul(patch: Partial<KwamiSoul>) {
    const current = sanitizeVoiceSettings(voiceSettings.value).soul
    // Any hand edit makes the soul your own (the preset chip unlights).
    setSoul({ ...current, ...patch, presetId: patch.presetId !== undefined ? patch.presetId : null })
  }

  function resetVoice() {
    voiceSettings.value = fresh()
  }

  return { voiceSettings, patchVoice, setPersona, editVoice, setSoul, patchSoul, resetVoice }
}

/** Adopt the newly-active account's voice on an in-place account switch. */
export function reloadKwamiVoiceSettings() {
  reloadPersistedJsonState<KwamiVoiceSettings>(VOICE_SETTINGS_KEY, fresh, isObjectLike)
  const state = useState<KwamiVoiceSettings>(VOICE_SETTINGS_KEY)
  state.value = sanitizeVoiceSettings(state.value)
}
