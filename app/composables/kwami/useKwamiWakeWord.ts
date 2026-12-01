// "Hey Nexow" — start a voice session without touching the screen.
//
// OFF by default and DEVICE-LOCAL (`nexow-kwami-wake` is not a synced settings key): a
// microphone permission belongs to one device, and turning listening on on a laptop must
// never start listening on a phone.
//
// While armed, the browser's speech recognition listens for the name (wakeWordBrowser);
// a wake starts the voice session through the same door as the dock mic, carrying what
// was said after the name in as the first utterance. The engine stands down whenever it
// would compete or shouldn't run — a voice session is live (the mic is in use), the tab
// is hidden, the app is locked — and re-arms when that ends.
//
// Permission prompts are always a click: the setting's toggle arms the engine itself (a
// user gesture, so the browser may ask for the mic then); on a later visit it re-arms
// on its own only when the Permissions API already says "granted".

import { effectScope, shallowRef, watch } from 'vue'
import { createBrowserWakeWordEngine, browserRecognitionCtor } from '~/kwami/voice/wakeWordBrowser'
import type { WakeWordEngine } from '~/kwami/voice/wakeWord'
import { kwamiVoiceLive, kwamiWakeArmed, startKwamiVoice } from '~/kwami/voice/voiceLive'
import { voiceBcp47 } from '~/kwami/voice/voiceSettings'
import { onAppLocked } from '~/composables/account/useAppLock'

export type WakeWordState = 'off' | 'armed' | 'paused' | 'unsupported' | 'denied' | 'failed'

const WAKE_KEY = 'nexow-kwami-wake'

const state = shallowRef<WakeWordState>('off')
let engine: WakeWordEngine | null = null
let wired = false
/** Set once the user armed it with a click in this page (a permission prompt is fine). */
let armedByGesture = false

async function micGranted(): Promise<boolean> {
  try {
    const perm = await navigator.permissions?.query({ name: 'microphone' as PermissionName })
    return perm?.state === 'granted'
  } catch {
    return false
  }
}

export function useKwamiWakeWord() {
  const enabled = usePersistedBooleanState(WAKE_KEY, false)
  const nuxtApp = useNuxtApp()
  const supported = !!browserRecognitionCtor()

  function locale(): string {
    const i18n = nuxtApp.$i18n as unknown as { locale: { value: string } }
    return i18n?.locale?.value ?? 'en'
  }

  function stopEngine(next: WakeWordState) {
    engine?.stop()
    engine = null
    kwamiWakeArmed.value = false
    state.value = next
  }

  async function arm() {
    if (!enabled.value) return stopEngine('off')
    if (!supported) return stopEngine('unsupported')
    if (kwamiVoiceLive.value || (typeof document !== 'undefined' && document.visibilityState !== 'visible')) {
      return stopEngine('paused')
    }
    if (engine) return
    // Never prompt on our own: without a click in this page, only an already-granted mic.
    if (!armedByGesture && !(await micGranted())) return stopEngine('paused')
    if (!enabled.value || kwamiVoiceLive.value || engine) return
    engine = createBrowserWakeWordEngine({
      lang: voiceBcp47('auto', locale()),
      handlers: {
        onWake: ({ rest }) => {
          engine = null
          kwamiWakeArmed.value = false
          state.value = 'paused'
          void nuxtApp.runWithContext(() => startKwamiVoice(rest || undefined))
        },
        onUnavailable: (reason) => {
          engine = null
          kwamiWakeArmed.value = false
          state.value = reason
        }
      }
    })
    engine.start()
    if (engine) {
      kwamiWakeArmed.value = true
      state.value = 'armed'
    }
  }

  /** The setting's toggle (a click — the browser may ask for the microphone now). */
  function setEnabled(on: boolean) {
    enabled.value = on
    if (on) {
      armedByGesture = true
      void arm()
    } else {
      stopEngine('off')
    }
  }

  if (import.meta.client && !wired) {
    wired = true
    effectScope(true).run(() => {
      // A live session has the mic; when it ends, listen for the name again.
      watch(kwamiVoiceLive, () => {
        if (kwamiVoiceLive.value) stopEngine('paused')
        else void arm()
      })
      watch(enabled, () => void arm())
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') void arm()
        else if (engine) stopEngine('paused')
      })
      // A locked app does not listen.
      onAppLocked(() => {
        armedByGesture = false
        if (engine || state.value === 'armed') stopEngine('paused')
      })
      void arm()
    })
  }

  return { enabled, state, supported, setEnabled }
}

/** Test hook. */
export function __resetKwamiWakeWord(): void {
  engine?.stop()
  engine = null
  wired = false
  armedByGesture = false
  state.value = 'off'
  kwamiWakeArmed.value = false
}
