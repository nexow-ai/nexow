// Kwami's voices — the OpenAI Realtime voice catalog and the personas built on it. Pure.
//
// Kwami speaks through the Realtime API (`gpt-realtime-2.1-mini`): OpenAI deprecated the
// Speech API models (`tts-1`, `gpt-4o-mini-tts`) with a 2027-01-06 shutdown and names
// Realtime as the replacement. A persona is a ready-made voice: which voice, how fast,
// and the delivery direction the model gets as instructions (kwami.io ships the same
// idea as its Jarvis/Friday "voice personas"). Picking a persona fills the three
// fields; editing any of them by hand makes the voice `custom`.
//
// A Realtime session can't change voice once it has spoken — a new voice applies the
// next time a voice session starts.

/** Built-in voices of the Realtime API. */
export const OPENAI_VOICES = [
  'marin',
  'cedar',
  'alloy',
  'ash',
  'ballad',
  'coral',
  'echo',
  'sage',
  'shimmer',
  'verse'
] as const

export type OpenAiVoiceId = (typeof OPENAI_VOICES)[number]

/** OpenAI's own recommendation for the most natural speech. */
export const RECOMMENDED_VOICES: ReadonlySet<OpenAiVoiceId> = new Set(['marin', 'cedar'])

export function isOpenAiVoice(v: unknown): v is OpenAiVoiceId {
  return typeof v === 'string' && (OPENAI_VOICES as readonly string[]).includes(v)
}

// ── ElevenLabs (platform engine only) ──
// Kwami's mouth can be an ElevenLabs voice instead: the Realtime session still listens,
// /api/copilot/voice/speak reads each chunk aloud. The ids are ElevenLabs' (20 chars),
// never an OpenAI name, so a voice id says by itself which provider speaks it.

export interface ElevenVoice {
  id: string
  name: string
  gender: 'female' | 'male'
  /** BCP-47, or '' for a premade multilingual voice. */
  language: string
  /** Voice Library voices need a paid ElevenLabs plan; the server falls back to Rachel. */
  paid: boolean
}

/** Keep in sync with kwami's ELEVEN_VOICES + VOICE_FALLBACK_TTS_VOICES.elevenlabs (test/kwami/voice/voiceCore.test.ts checks). */
export const ELEVEN_VOICES: readonly ElevenVoice[] = [
  { id: '21m00Tcm4TlvDq8ikWAM', name: 'Rachel', gender: 'female', language: '', paid: false },
  { id: 'pNInz6obpgDQGcFmaJgB', name: 'Adam', gender: 'male', language: '', paid: false },
  { id: '7ilYbYb99yBZGMUUKSaf', name: 'Alex', gender: 'male', language: 'es-ES', paid: true },
  { id: 'ERYLdjEaddaiN9sDjaMX', name: 'Gabriela', gender: 'female', language: 'es-ES', paid: true },
  { id: 'ZCh4e9eZSUf41K4cmCEL', name: 'Emilio', gender: 'male', language: 'es-ES', paid: true },
  { id: 'KHCvMklQZZo0O30ERnVn', name: 'Sara', gender: 'female', language: 'es-ES', paid: true },
  { id: '5IDdqnXnlsZ1FCxoOFYg', name: 'Jesús', gender: 'male', language: 'es-ES', paid: true },
  { id: 'SDVJaMLoJa7wc3s2sn7d', name: 'Lydia', gender: 'female', language: 'es-ES', paid: true },
  { id: 'y6WtESLj18d0diFRruBs', name: 'David', gender: 'male', language: 'es-ES', paid: true },
  { id: '1eHrpOW5l98cxiSRjbzJ', name: 'Raquel', gender: 'female', language: 'es-ES', paid: true },
  { id: '43h7ymOnaaYdWr3dRbsS', name: 'Jaime', gender: 'male', language: 'es-ES', paid: true },
  { id: 'RgXx32WYOGrd7gFNifSf', name: 'Eva', gender: 'female', language: 'es-ES', paid: true },
  { id: '5egO01tkUjEzu7xSSE8M', name: 'Carmelo', gender: 'male', language: 'es-ES', paid: true },
  { id: '9oWKy782oltLmeuOUdq7', name: 'Alegría', gender: 'female', language: 'es-ES', paid: true }
]

/** Premade, on every plan: what a refused Voice Library voice falls back to. */
export const ELEVEN_DEFAULT_VOICE = '21m00Tcm4TlvDq8ikWAM'

export function isElevenVoice(v: unknown): v is string {
  return typeof v === 'string' && ELEVEN_VOICES.some((x) => x.id === v)
}

/** Any voice Kwami can speak with: an OpenAI Realtime name or an ElevenLabs id. */
export type KwamiVoiceId = OpenAiVoiceId | (string & {})

export function isKwamiVoice(v: unknown): v is KwamiVoiceId {
  return isOpenAiVoice(v) || isElevenVoice(v)
}

export function voiceLabel(id: KwamiVoiceId): string {
  return ELEVEN_VOICES.find((x) => x.id === id)?.name ?? id.charAt(0).toUpperCase() + id.slice(1)
}

export const VOICE_PERSONA_IDS = ['jarvis', 'friday', 'neutral', 'custom'] as const
export type VoicePersonaId = (typeof VOICE_PERSONA_IDS)[number]

export interface VoicePersona {
  id: Exclude<VoicePersonaId, 'custom'>
  icon: string
  voice: OpenAiVoiceId
  speed: number
  /** Delivery direction for the TTS model (English — the model reads it, not the user). */
  instructions: string
}

export const VOICE_PERSONAS: readonly VoicePersona[] = [
  {
    id: 'jarvis',
    icon: 'i-lucide-crosshair',
    voice: 'cedar',
    speed: 1,
    instructions:
      'Voice of a composed, precise AI butler. Calm and assured, warm underneath, a trace of dry wit. Measured pace, crisp consonants, no rush.'
  },
  {
    id: 'friday',
    icon: 'i-lucide-zap',
    voice: 'marin',
    speed: 1.05,
    instructions:
      'Voice of a quick, friendly assistant. Warm, upbeat and natural, like a colleague who is glad to help. Conversational rhythm.'
  },
  {
    id: 'neutral',
    icon: 'i-lucide-circle',
    voice: 'alloy',
    speed: 1,
    instructions: 'Clear, natural and relaxed. Even pace, neutral tone.'
  }
]

export function personaById(id: VoicePersonaId): VoicePersona | null {
  return VOICE_PERSONAS.find((p) => p.id === id) ?? null
}

/** Sentence every voice previews with (the shipped samples were generated from it). */
export const VOICE_SAMPLE_TEXT = 'Hi, I\'m Nexow. Ask me about your markets, your widgets, or anything on your screen.'

/** Static preview sample for a voice (generated by scripts/kwami-voice-samples.mjs). */
export function voiceSampleUrl(id: KwamiVoiceId): string {
  return isElevenVoice(id) ? `/voices/elevenlabs/${id}.mp3` : `/voices/openai/${id}.mp3`
}

export const VOICE_SPEED_MIN = 0.75
export const VOICE_SPEED_MAX = 1.5
