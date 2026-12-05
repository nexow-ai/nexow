// Request bodies of the platform voice routes — pure validators shared by the server
// routes and their tests. Everything client-sent is clamped here: a voice from the
// catalog only, a bounded delivery text, a language from the list, a session id that
// is safe to embed in an idempotency key.

import { VOICE_MAX_SESSION_MINUTES, VOICE_PREPAID_MINUTES } from '../../codegen/credits'
import { SPEECH_MAX_CHUNK_CHARS } from './speech'
import { isElevenVoice, isOpenAiVoice, type OpenAiVoiceId } from './voicePersonas'
import { clampSpeed, VOICE_INSTRUCTIONS_MAX, VOICE_LANGUAGES, type VoiceLanguage, type VoiceMode } from './voiceSettings'

/** Delivery = persona instructions + soul tone. */
export const VOICE_DELIVERY_MAX = VOICE_INSTRUCTIONS_MAX * 2

const SESSION_ID = /^[A-Za-z0-9_-]{8,64}$/

export interface VoiceSessionRequest {
  sessionId: string
  voice: OpenAiVoiceId
  speed: number
  delivery: string
  language: VoiceLanguage
  /** The app's language: the accent the voice defaults to when `language` is 'auto'. */
  uiLanguage?: Exclude<VoiceLanguage, 'auto'>
  mode: VoiceMode
}

export type Parsed<T> = { ok: true, value: T } | { ok: false, message: string }

const rec = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null)

export function validateVoiceSessionBody(body: unknown): Parsed<VoiceSessionRequest> {
  const o = rec(body)
  if (!o) return { ok: false, message: 'Missing body' }
  const sessionId = typeof o.sessionId === 'string' ? o.sessionId : ''
  if (!SESSION_ID.test(sessionId)) return { ok: false, message: 'Bad sessionId' }
  if (!isOpenAiVoice(o.voice)) return { ok: false, message: 'Unknown voice' }
  const language = typeof o.language === 'string' && (VOICE_LANGUAGES as readonly string[]).includes(o.language) ? (o.language as VoiceLanguage) : 'auto'
  const mode: VoiceMode = o.mode === 'pushToTalk' ? 'pushToTalk' : 'handsFree'
  const delivery = typeof o.delivery === 'string' ? o.delivery.replace(/\s+/g, ' ').trim().slice(0, VOICE_DELIVERY_MAX) : ''
  // Optional and dropped when unknown: an older client never sends it.
  const uiLanguage = typeof o.uiLanguage === 'string' && o.uiLanguage !== 'auto' && (VOICE_LANGUAGES as readonly string[]).includes(o.uiLanguage)
    ? (o.uiLanguage as Exclude<VoiceLanguage, 'auto'>)
    : undefined
  return { ok: true, value: { sessionId, voice: o.voice, speed: clampSpeed(o.speed), delivery, language, ...(uiLanguage ? { uiLanguage } : {}), mode } }
}

/** One chunk is at most SPEECH_MAX_CHUNK_CHARS; a cut-in line or the tail can run a bit longer. */
export const VOICE_SPEAK_MAX_CHARS = SPEECH_MAX_CHUNK_CHARS * 2

const CHUNK_ID = /^[A-Za-z0-9_-]{1,32}$/

export interface VoiceSpeakRequest {
  sessionId: string
  chunkId: string
  voice: string
  text: string
  language: VoiceLanguage
}

export function validateVoiceSpeakBody(body: unknown): Parsed<VoiceSpeakRequest> {
  const o = rec(body)
  if (!o) return { ok: false, message: 'Missing body' }
  const sessionId = typeof o.sessionId === 'string' ? o.sessionId : ''
  if (!SESSION_ID.test(sessionId)) return { ok: false, message: 'Bad sessionId' }
  const chunkId = typeof o.chunkId === 'string' ? o.chunkId : ''
  if (!CHUNK_ID.test(chunkId)) return { ok: false, message: 'Bad chunkId' }
  if (!isElevenVoice(o.voice)) return { ok: false, message: 'Unknown voice' }
  const text = typeof o.text === 'string' ? o.text.replace(/\s+/g, ' ').trim().slice(0, VOICE_SPEAK_MAX_CHARS) : ''
  if (!text) return { ok: false, message: 'Missing text' }
  const language = typeof o.language === 'string' && (VOICE_LANGUAGES as readonly string[]).includes(o.language) ? (o.language as VoiceLanguage) : 'auto'
  return { ok: true, value: { sessionId, chunkId, voice: o.voice, text, language } }
}

export interface VoiceTickRequest {
  sessionId: string
  /** 1-based minute being paid for — the first `VOICE_PREPAID_MINUTES` are paid at mint. */
  minute: number
}

export function validateVoiceTickBody(body: unknown): Parsed<VoiceTickRequest> {
  const o = rec(body)
  if (!o) return { ok: false, message: 'Missing body' }
  const sessionId = typeof o.sessionId === 'string' ? o.sessionId : ''
  if (!SESSION_ID.test(sessionId)) return { ok: false, message: 'Bad sessionId' }
  const minute = typeof o.minute === 'number' && Number.isInteger(o.minute) ? o.minute : NaN
  if (!(minute > VOICE_PREPAID_MINUTES) || minute > VOICE_MAX_SESSION_MINUTES) return { ok: false, message: 'Bad minute' }
  return { ok: true, value: { sessionId, minute } }
}
