// Which speech engine a Kwami voice session runs on — pure.
//
//   platform       Nexow's /api/copilot/voice/* routes on the platform OpenAI key, billed
//                  as credits. Only for platform mode with a signed-in cloud account.
//   openai-direct  The browser talks to api.openai.com on the user's OWN OpenAI key
//                  (Connections → AI → OpenAI). Private mode's promise is that keys and
//                  content never pass through Nexow, so private mode never uses the
//                  platform routes — with a key it goes direct, without one it falls back.
//   browser        The browser's own SpeechRecognition + speechSynthesis. Free, no key,
//                  quality depends on the OS; Chrome's recognition goes through Google.
//   unavailable    Nothing can listen (e.g. Firefox: no SpeechRecognition) and no key.

export type VoiceEngineId = 'platform' | 'openai-direct' | 'browser'
export type VoiceEnginePreference = 'auto' | 'openai' | 'browser'

export interface VoiceEngineInputs {
  mode: 'platform' | 'private'
  /** Signed in to a cloud account (platform routes need a session). */
  cloud: boolean
  /** A readable OpenAI key on this device. */
  hasOpenAiKey: boolean
  preference: VoiceEnginePreference
  /** `SpeechRecognition` exists. */
  browserStt: boolean
  /** `speechSynthesis` exists. */
  browserTts: boolean
}

export type VoiceEnginePick =
  | { engine: VoiceEngineId }
  | { engine: 'unavailable', reason: 'noBrowserSpeech' | 'noKey' }

export function pickVoiceEngine(i: VoiceEngineInputs): VoiceEnginePick {
  const browserOk = i.browserStt && i.browserTts
  const browser = (): VoiceEnginePick =>
    browserOk ? { engine: 'browser' } : { engine: 'unavailable', reason: i.hasOpenAiKey ? 'noBrowserSpeech' : 'noKey' }

  if (i.preference === 'browser') return browser()

  if (i.mode === 'private') {
    if (i.hasOpenAiKey) return { engine: 'openai-direct' }
    return browser()
  }

  // Platform mode.
  if (i.cloud) return { engine: 'platform' }
  if (i.hasOpenAiKey) return { engine: 'openai-direct' }
  return browser()
}
