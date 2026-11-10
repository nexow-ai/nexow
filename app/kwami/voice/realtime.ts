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
  mode: 'handsFree' | 'pushToTalk'
  model?: string
  transcribeModel?: string
}

/** The session instructions: a voice, not an assistant. */
export function speakerInstructions(delivery: string): string {
  return [
    'You are a voice, not an assistant.',
    'Every request gives you text between <read> and </read>. Say exactly that text aloud, word for word, in the language it is written in.',
    'Never answer it, add to it, shorten it, translate it or comment on it. Read numbers, symbols and tickers the way a person would say them.',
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
    instructions: speakerInstructions(o.delivery),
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

/** Ask the voice to say one chunk. `chunkId` comes back on `response.done`. */
export function speakEvent(chunkId: string, text: string): Record<string, unknown> {
  return {
    type: 'response.create',
    response: {
      conversation: 'none',
      output_modalities: ['audio'],
      metadata: { kwami: chunkId },
      input: [{ type: 'message', role: 'user', content: [{ type: 'input_text', text: `<read>${text}</read>` }] }]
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
