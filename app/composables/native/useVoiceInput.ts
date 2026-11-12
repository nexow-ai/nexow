// Dictation for the app's text composers (Copilot, widget chat), via the Web
// Speech API's recognition half.
//
// This is the highest-value native feature on a phone that this app has: typing
// "show me BTC funding rates against open interest for the last week" on a
// touchscreen is miserable, and it is exactly the kind of sentence the composers
// want. Chrome/Edge and Safari 14.5+ both support it (Safari routes through the
// same dictation engine as the keyboard mic key), behind the webkit prefix on
// both.
//
// Interim results are surfaced separately from final ones so the composer can
// show words appearing live and only commit the settled transcript — otherwise
// the textarea flickers as the engine revises its guess.

import { localeBcp47 } from '~/utils/ui/localeTags'

export type VoiceInputError = 'denied' | 'noSpeech' | 'network' | 'unsupported' | 'unknown'

/** Map SpeechRecognitionErrorEvent.error onto something explainable. */
function classifyVoiceError(code: string): VoiceInputError {
  if (code === 'not-allowed' || code === 'service-not-allowed') return 'denied'
  if (code === 'no-speech') return 'noSpeech'
  if (code === 'network') return 'network'
  return 'unknown'
}

export function useVoiceInput() {
  const { isSupported } = useNativeCapabilities()
  const { haptic } = useHaptics()
  const { locale } = useI18n({ useScope: 'global' })

  const voiceSupported = computed(() => isSupported('speech'))
  const listening = ref(false)
  /** Settled text: append this to the composer. */
  const transcript = ref('')
  /** The engine's current guess — render greyed, never commit. */
  const interim = ref('')
  const voiceError = ref<VoiceInputError | null>(null)

  let recognition: SpeechRecognition | null = null

  function stopListening(): void {
    if (!recognition) return
    try {
      recognition.stop()
    } catch {
      /* already stopped */
    }
    recognition = null
    listening.value = false
    interim.value = ''
  }

  /**
   * Start dictating. `onFinal` fires per settled phrase, which is what a composer
   * should append — the engine emits several over one utterance.
   *
   * Must be called from a user gesture: both engines require it for the mic
   * permission prompt.
   */
  function startListening(onFinal?: (text: string) => void): boolean {
    if (!import.meta.client || !voiceSupported.value) {
      voiceError.value = 'unsupported'
      return false
    }
    stopListening()
    voiceError.value = null
    transcript.value = ''
    interim.value = ''

    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition
    if (!Ctor) {
      voiceError.value = 'unsupported'
      return false
    }

    recognition = new Ctor()
    // Follow the app's language: dictating Spanish into an en-US recognizer
    // produces confident nonsense rather than an error.
    recognition.lang = localeBcp47(locale.value)
    recognition.continuous = true
    recognition.interimResults = true
    recognition.maxAlternatives = 1

    recognition.onresult = (event) => {
      let settled = ''
      let pending = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (!result) continue
        const text = result[0]?.transcript ?? ''
        if (result.isFinal) settled += text
        else pending += text
      }
      interim.value = pending
      if (settled) {
        transcript.value += settled
        onFinal?.(settled.trim())
      }
    }

    recognition.onerror = (event) => {
      voiceError.value = classifyVoiceError(event.error)
      // 'no-speech' is the engine giving up on silence, not a failure worth
      // buzzing about; anything else means the user's input went nowhere.
      if (voiceError.value !== 'noSpeech') haptic('error')
      stopListening()
    }

    recognition.onend = () => {
      // Fires on stop() AND on the engine's own idle timeout. Reflect it so the
      // mic button never stays lit over a dead recognizer.
      listening.value = false
      interim.value = ''
      recognition = null
    }

    try {
      recognition.start()
      listening.value = true
      haptic('pick')
      return true
    } catch {
      // start() throws if called twice; treat as "already listening".
      voiceError.value = 'unknown'
      recognition = null
      return false
    }
  }

  function toggleListening(onFinal?: (text: string) => void): void {
    if (listening.value) stopListening()
    else startListening(onFinal)
  }

  onBeforeUnmount(stopListening)

  return {
    voiceSupported,
    listening,
    transcript,
    interim,
    voiceError,
    startListening,
    stopListening,
    toggleListening
  }
}
