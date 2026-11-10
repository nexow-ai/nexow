// The Kwami voice session's state — a pure reducer over orthogonal flags.
//
// A conversation is several things happening at once: the ear (are you talking, are we
// transcribing you), the turn (is the Copilot working on an answer) and the mouth (is
// Kwami speaking). Modelling them as one linear phase loses the overlaps that matter —
// you can talk WHILE Kwami speaks (barge-in) and the Copilot can still be running a tool
// after Kwami went quiet. So the state keeps the three apart and `voicePhase` derives the
// one word the UI shows, with a fixed priority: what you're doing beats what we're doing.

export type VoiceSessionStatus = 'off' | 'starting' | 'on' | 'error'
export type VoiceEar = 'idle' | 'hearing' | 'transcribing'
export type VoiceTurn = 'idle' | 'waiting' | 'running'
export type VoiceErrorCode =
  | 'micDenied'
  | 'micMissing'
  | 'micLost'
  | 'unsupported'
  | 'noCredits'
  | 'transcribeFailed'
  | 'speakFailed'
  | 'unknown'

export interface VoiceState {
  status: VoiceSessionStatus
  ear: VoiceEar
  /** `waiting` = sent, no answer text yet; `running` = the answer is streaming. */
  turn: VoiceTurn
  speaking: boolean
  muted: boolean
  /** An utterance heard while the turn was still running — sent when it settles. */
  queued: boolean
  error: VoiceErrorCode | null
}

export type VoicePhase =
  | 'off'
  | 'starting'
  | 'error'
  | 'muted'
  | 'hearing'
  | 'transcribing'
  | 'speaking'
  | 'thinking'
  | 'listening'

/** kwami's avatar states. */
export type AvatarVoiceState = 'idle' | 'listening' | 'thinking' | 'speaking'

export type VoiceAction =
  | { type: 'start' }
  | { type: 'ready' }
  | { type: 'fail', code: VoiceErrorCode }
  | { type: 'end' }
  | { type: 'speechStart' }
  | { type: 'speechEnd' }
  /** The utterance was too short / empty / failed softly — back to listening. */
  | { type: 'heardNothing' }
  /** Transcript handed to the Copilot. */
  | { type: 'sent' }
  /** Transcript held because a turn is still running. */
  | { type: 'queue' }
  /** The queued transcript went out. */
  | { type: 'dequeued' }
  | { type: 'answerText' }
  | { type: 'turnSettled' }
  | { type: 'speakStart' }
  | { type: 'speakEnd' }
  | { type: 'mute', muted: boolean }

export const INITIAL_VOICE_STATE: VoiceState = Object.freeze({
  status: 'off',
  ear: 'idle',
  turn: 'idle',
  speaking: false,
  muted: false,
  queued: false,
  error: null
}) as VoiceState

export function voiceReducer(s: VoiceState, a: VoiceAction): VoiceState {
  switch (a.type) {
    case 'start':
      if (s.status === 'on' || s.status === 'starting') return s
      return { ...INITIAL_VOICE_STATE, status: 'starting' }
    case 'ready':
      return s.status === 'starting' ? { ...s, status: 'on', error: null } : s
    case 'fail':
      return { ...INITIAL_VOICE_STATE, status: 'error', error: a.code }
    case 'end':
      return { ...INITIAL_VOICE_STATE }
  }
  // Everything below only means something while the session is live.
  if (s.status !== 'on') return s
  switch (a.type) {
    case 'speechStart':
      return s.muted ? s : { ...s, ear: 'hearing' }
    case 'speechEnd':
      return s.ear === 'hearing' ? { ...s, ear: 'transcribing' } : s
    case 'heardNothing':
      return { ...s, ear: 'idle' }
    case 'sent':
      return { ...s, ear: 'idle', turn: 'waiting' }
    case 'queue':
      return { ...s, ear: 'idle', queued: true }
    case 'dequeued':
      return { ...s, queued: false, turn: 'waiting' }
    case 'answerText':
      return s.turn === 'waiting' ? { ...s, turn: 'running' } : s
    case 'turnSettled':
      return { ...s, turn: 'idle' }
    case 'speakStart':
      return { ...s, speaking: true }
    case 'speakEnd':
      return { ...s, speaking: false }
    case 'mute':
      return { ...s, muted: a.muted, ear: a.muted ? 'idle' : s.ear }
  }
  return s
}

/** The one word the UI shows. What YOU are doing outranks what Kwami is doing. */
export function voicePhase(s: VoiceState): VoicePhase {
  if (s.status === 'off') return 'off'
  if (s.status === 'starting') return 'starting'
  if (s.status === 'error') return 'error'
  if (s.ear === 'hearing') return 'hearing'
  if (s.ear === 'transcribing') return 'transcribing'
  if (s.speaking) return 'speaking'
  if (s.turn !== 'idle' || s.queued) return 'thinking'
  if (s.muted) return 'muted'
  return 'listening'
}

export function avatarStateFor(phase: VoicePhase): AvatarVoiceState {
  switch (phase) {
    case 'hearing':
    case 'listening':
      return 'listening'
    case 'transcribing':
    case 'thinking':
    case 'starting':
      return 'thinking'
    case 'speaking':
      return 'speaking'
    default:
      return 'idle'
  }
}

/** A turn is in flight (a new utterance must wait for it). */
export function turnBusy(s: VoiceState): boolean {
  return s.turn !== 'idle'
}
