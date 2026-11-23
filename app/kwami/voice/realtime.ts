// Kwami's ears and mouth on the OpenAI Realtime API — pure protocol helpers.
//
// The Copilot is the brain; the Realtime session is only a voice. One WebRTC session per
// voice conversation does two jobs:
//
//   EARS   the mic streams in; server-side semantic turn detection decides when you've
//          finished a thought and the transcription model writes it down. Turn detection
//          is configured with `create_response: false, interrupt_response: false`, so
//          the realtime model NEVER answers on its own — the transcript goes to the
//          Copilot instead.
//   MOUTH  each chunk of the Copilot's answer is sent as an OUT-OF-BAND response
//          (`conversation: 'none'`, a fresh context per chunk) asking the model to read
//          the text aloud verbatim. Audio comes back on the WebRTC track, which the
//          browser plays with its own echo cancellation — so you can talk over Kwami.
//
// Everything here builds or reads JSON; the composable owns the RTCPeerConnection.
// The same session config is used by the server's mint route (platform key) and the
// browser's private path (the user's own key).

export const REALTIME_MODEL = 'gpt-realtime-2.1-mini'
/** Transcription model for the mic (realtime sessions take the 4o transcribe family). */
export const REALTIME_TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe'
export const REALTIME_CALLS_URL = 'https://api.openai.com/v1/realtime/calls'
export const REALTIME_CLIENT_SECRETS_URL = 'https://api.openai.com/v1/realtime/client_secrets'
/** The data channel name the Realtime API listens on. */
export const REALTIME_EVENTS_CHANNEL = 'oai-events'
/** Per-response output cap — one chunk is a few sentences. */
export const REALTIME_MAX_OUTPUT_TOKENS = 4096

export interface RealtimeVoiceOptions {
  voice: string
  speed: number
  /** Delivery direction (persona + soul tone). */
  delivery: string
  /** ISO-639-1, or 'auto'. */
  language: string
  /** The app's language (ISO-639-1). With `language: 'auto'` it is the accent the voice
   *  defaults to; a text written in another language is still read in that one's accent. */
  uiLanguage?: string
  mode: 'handsFree' | 'pushToTalk'
  model?: string
  transcribeModel?: string
}

/** English names of the languages the voice is told about (the model reads them). */
const SPEECH_LANGUAGE_NAMES: Record<string, string> = {
  en: 'English',
  es: 'Spanish',
  fr: 'French',
  de: 'German',
  it: 'Italian',
  pt: 'Portuguese',
  ja: 'Japanese',
  zh: 'Mandarin Chinese'
}

/** A language the voice can be told to speak natively, or undefined. */
export function speechLanguage(code: unknown): string | undefined {
  return typeof code === 'string' && code in SPEECH_LANGUAGE_NAMES ? code : undefined
}

/**
 * How the voice should sound for the language. The Realtime voices default to an English
 * accent; a French text read without being told reads like an English speaker attempting
 * French. So the session is told the accent to use: the pinned language, else the app's
 * language as the default and each text's own language when it is written in another.
 */
function accentInstructions(language: string | undefined, uiLanguage: string | undefined): string {
  const pinned = speechLanguage(language)
  const ui = speechLanguage(uiLanguage)
  const own = 'When <read> carries a lang attribute (lang="fr"), that is the language of the text: read it with that language\'s native accent.'
  if (pinned) {
    return `Speak ${SPEECH_LANGUAGE_NAMES[pinned]} as a native ${SPEECH_LANGUAGE_NAMES[pinned]} speaker would: native accent, rhythm and pronunciation, never an English accent. ${own}`
  }
  return [
    'Read every text with the native accent and pronunciation of the language it is written in: French as a native French speaker, Spanish as a native Spanish speaker, and so on. Never read a text that is not English with an English accent.',
    own,
    ui ? `The listener's language is ${SPEECH_LANGUAGE_NAMES[ui]}: when a text could be either, use a native ${SPEECH_LANGUAGE_NAMES[ui]} accent.` : ''
  ]
    .filter(Boolean)
    .join(' ')
}

/** The session instructions: a voice, not an assistant. */
export function speakerInstructions(delivery: string, language?: string, uiLanguage?: string): string {
  return [
    'You are a voice, not an assistant.',
    'Every request gives you text between <read> and </read>. Say exactly that text aloud, word for word, in the language it is written in.',
    'Never answer it, add to it, shorten it, translate it or comment on it. Read numbers, symbols and tickers the way a person would say them.',
    accentInstructions(language, uiLanguage),
    delivery.trim() ? `Delivery: ${delivery.trim()}` : ''
  ]
    .filter(Boolean)
    .join('\n')
}

/** `session` config for a client secret (server) or a `session.update` (private path). */
export function realtimeSessionConfig(o: RealtimeVoiceOptions): Record<string, unknown> {
  const transcription: Record<string, unknown> = { model: o.transcribeModel || REALTIME_TRANSCRIBE_MODEL }
  if (o.language && o.language !== 'auto') transcription.language = o.language
  return {
    type: 'realtime',
    model: o.model || REALTIME_MODEL,
    output_modalities: ['audio'],
    instructions: speakerInstructions(o.delivery, o.language, o.uiLanguage),
    max_output_tokens: REALTIME_MAX_OUTPUT_TOKENS,
    audio: {
      input: {
        // Laptop and desk mics are far-field; near_field is for headsets.
        noise_reduction: { type: 'far_field' },
        transcription,
        // Push-to-talk: no detection — the client commits the buffer on release.
        turn_detection:
          o.mode === 'pushToTalk'
            ? null
            : { type: 'semantic_vad', eagerness: 'auto', create_response: false, interrupt_response: false }
      },
      output: { voice: o.voice, speed: o.speed }
    }
  }
}

/**
 * Ask the voice to say one chunk. `chunkId` comes back on `response.done`. `lang` (a
 * language from the list) names the chunk's language so it is read with that accent.
 */
export function speakEvent(chunkId: string, text: string, lang?: string): Record<string, unknown> {
  const code = speechLanguage(lang)
  return {
    type: 'response.create',
    response: {
      conversation: 'none',
      output_modalities: ['audio'],
      metadata: { kwami: chunkId },
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `${code ? `<read lang="${code}">` : '<read>'}${text}</read>` }] }]
    }
  }
}

/** Stop talking NOW: cancel the generation and drop the audio already buffered. */
export function silenceEvents(): Record<string, unknown>[] {
  return [{ type: 'response.cancel' }, { type: 'output_audio_buffer.clear' }]
}

/** Push-to-talk press: forget anything the mic picked up before. */
export function pressStartEvent(): Record<string, unknown> {
  return { type: 'input_audio_buffer.clear' }
}

/** Push-to-talk release: what was said is one turn. */
export function pressEndEvent(): Record<string, unknown> {
  return { type: 'input_audio_buffer.commit' }
}

/** Drop a transcribed user item so the session's context stays empty (nothing reads it). */
export function forgetItemEvent(itemId: string): Record<string, unknown> {
  return { type: 'conversation.item.delete', item_id: itemId }
}

export type RealtimeSignal =
  | { kind: 'ready' }
  | { kind: 'speechStarted' }
  | { kind: 'speechStopped' }
  | { kind: 'transcriptDelta', itemId: string, delta: string }
  | { kind: 'transcript', itemId: string, text: string }
  | { kind: 'transcriptFailed', itemId: string }
  | { kind: 'responseDone', chunkId: string | null, status: string, outputAudioTokens: number }
  | { kind: 'audioStarted' }
  | { kind: 'audioStopped' }
  | { kind: 'error', code: string, message: string }

const str = (v: unknown): string => (typeof v === 'string' ? v : '')
const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})

/** One server event (already JSON-parsed) → what it means for the session, or null. */
export function readRealtimeEvent(raw: unknown): RealtimeSignal | null {
  const e = rec(raw)
  switch (e.type) {
    case 'session.created':
    case 'session.updated':
      return { kind: 'ready' }
    case 'input_audio_buffer.speech_started':
      return { kind: 'speechStarted' }
    case 'input_audio_buffer.speech_stopped':
    case 'input_audio_buffer.committed':
      return { kind: 'speechStopped' }
    case 'conversation.item.input_audio_transcription.delta':
      return { kind: 'transcriptDelta', itemId: str(e.item_id), delta: str(e.delta) }
    case 'conversation.item.input_audio_transcription.completed':
      return { kind: 'transcript', itemId: str(e.item_id), text: str(e.transcript).trim() }
    case 'conversation.item.input_audio_transcription.failed':
      return { kind: 'transcriptFailed', itemId: str(e.item_id) }
    case 'response.done': {
      const r = rec(e.response)
      const meta = rec(r.metadata)
      const details = rec(rec(r.usage).output_token_details)
      const audio = typeof details.audio_tokens === 'number' ? details.audio_tokens : 0
      return { kind: 'responseDone', chunkId: str(meta.kwami) || null, status: str(r.status) || 'completed', outputAudioTokens: audio }
    }
    case 'output_audio_buffer.started':
      return { kind: 'audioStarted' }
    case 'output_audio_buffer.stopped':
    case 'output_audio_buffer.cleared':
      return { kind: 'audioStopped' }
    case 'error': {
      const err = rec(e.error)
      return { kind: 'error', code: str(err.code) || str(err.type) || 'error', message: str(err.message) }
    }
  }
  return null
}

/**
 * Errors that are NOT fatal to the session: cancelling a response that already ended,
 * clearing an empty buffer, deleting an item that is gone. Everything else ends it.
 */
export function isBenignRealtimeError(code: string): boolean {
  return /cancel.*not.*active|response_cancel_not_active|buffer.*(empty|too_small)|item.*not.*found|invalid_value.*item_id/i.test(code)
}

/**
 * Barge-in that can't be outrun. Talking over Kwami sends `response.cancel` +
 * `output_audio_buffer.clear` — but a chunk asked for a moment earlier may not have
 * STARTED yet: the server answers both with an error (nothing to cancel, nothing
 * playing) and then plays the chunk anyway, seconds after the user said "stop"
 * (seen live: response.created 250 ms before the cancel, audio 150 ms after it).
 *
 * The tracker remembers every chunk asked for and not yet done; silence() marks them
 * all. Any of those that the server creates or starts playing afterwards is cancelled /
 * cleared on sight, and its "audio started" is not reported as Kwami speaking.
 */
export interface SilenceTracker {
  /** A chunk was asked for (speakEvent sent). */
  sent(chunkId: string): void
  /** The user talked over Kwami: the events to send now. */
  silence(): Record<string, unknown>[]
  /** A server event: what to send in reply, and whether to hide it from the session. */
  onServerEvent(raw: unknown): { send: Record<string, unknown>[], suppress: boolean }
}

export function createSilenceTracker(max = 64): SilenceTracker {
  const pending = new Set<string>()
  const silenced = new Set<string>()
  const chunkOf = new Map<string, string>()
  let active: string | null = null
  const remember = (set: Set<string>, v: string) => {
    set.add(v)
    if (set.size > max) set.delete(set.values().next().value as string)
  }
  return {
    sent(chunkId) {
      remember(pending, chunkId)
    },
    silence() {
      for (const c of pending) remember(silenced, c)
      return [
        active ? { type: 'response.cancel', response_id: active } : { type: 'response.cancel' },
        { type: 'output_audio_buffer.clear' }
      ]
    },
    onServerEvent(raw) {
      const e = rec(raw)
      const r = rec(e.response)
      const responseId = str(r.id) || str(e.response_id)
      switch (e.type) {
        case 'response.created': {
          const chunk = str(rec(r.metadata).kwami)
          if (responseId && chunk) chunkOf.set(responseId, chunk)
          active = responseId || null
          // Created after the user talked over it: cancel it before it makes a sound.
          if (chunk && silenced.has(chunk)) return { send: [{ type: 'response.cancel', response_id: responseId }], suppress: false }
          return { send: [], suppress: false }
        }
        case 'response.done': {
          const chunk = chunkOf.get(responseId) ?? str(rec(r.metadata).kwami)
          if (chunk) pending.delete(chunk)
          if (active === responseId) active = null
          return { send: [], suppress: false }
        }
        case 'output_audio_buffer.started': {
          const chunk = chunkOf.get(responseId)
          // A silenced chunk began playing anyway: cut it, and don't report it as speech.
          if (chunk && silenced.has(chunk)) return { send: [{ type: 'output_audio_buffer.clear' }], suppress: true }
          return { send: [], suppress: false }
        }
      }
      return { send: [], suppress: false }
    }
  }
}
