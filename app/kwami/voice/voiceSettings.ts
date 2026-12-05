// The Kwami voice settings document (`nexow-kwami-voice`, synced per account) — pure.
//
// Arrives from places nobody controls (restored localStorage, a settings doc another
// build wrote, a hand edit), so `sanitizeVoiceSettings` is the contract: every field
// clamped, every enum checked, unknown keys dropped.

import { localeBcp47 } from '~/utils/ui/localeTags'
import type { VoiceEnginePreference } from './engines'
import { DEFAULT_SOUL, sanitizeSoul, type KwamiSoul } from './soul'
import {
  isKwamiVoice,
  personaById,
  VOICE_PERSONA_IDS,
  VOICE_SPEED_MAX,
  VOICE_SPEED_MIN,
  type KwamiVoiceId,
  type VoicePersonaId
} from './voicePersonas'

export const VOICE_SETTINGS_KEY = 'nexow-kwami-voice'
export const VOICE_SETTINGS_REV = 1

/** Languages offered for speech recognition ('auto' = let the model detect). */
export const VOICE_LANGUAGES = ['auto', 'en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'zh'] as const
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number]

/** Spoken turns: `quick` runs a fast model for snappy replies; `chat` keeps the picker's. */
export type VoiceReplyModel = 'quick' | 'chat'
export type VoiceMode = 'handsFree' | 'pushToTalk'

export const VOICE_INSTRUCTIONS_MAX = 500

/** Quick replies: the fast Copilot model + the fast dial, for a snappy spoken answer. */
export const VOICE_QUICK_MODEL = 'anthropic/claude-haiku-5.5'

/** Recognition language → BCP-47 for the browser engine ('auto' follows the UI locale). */
export function voiceBcp47(language: VoiceLanguage, uiLocale: string): string {
  return localeBcp47(language === 'auto' ? uiLocale : language)
}

export interface KwamiVoiceSettings {
  rev: number
  engine: VoiceEnginePreference
  personaId: VoicePersonaId
  /** An OpenAI Realtime voice, or an ElevenLabs id (platform engine only). */
  voice: KwamiVoiceId
  speed: number
  /** Delivery direction for the TTS model. */
  instructions: string
  language: VoiceLanguage
  replyModel: VoiceReplyModel
  mode: VoiceMode
  /** Talking over Kwami stops it. */
  bargeIn: boolean
  /** Browser engine: the system voice's `voiceURI` ('' = the OS default). */
  browserVoice: string
  soul: KwamiSoul
  /** Minutes of silence before Kwami hangs up (0 = never while the app is visible).
   *  Never while a build Kwami started is still on its way. */
  idleMinutes: number
  /** Simple commands ("next screen", "open settings", "stop") run on the device at
   *  once instead of going through the Copilot. */
  fastPath: boolean
}

/** The idle hang-up choices, in minutes (0 = never while visible). */
export const VOICE_IDLE_MINUTES = [3, 5, 10, 20, 30, 0] as const

const JARVIS = personaById('jarvis')!

export const DEFAULT_VOICE_SETTINGS: KwamiVoiceSettings = {
  rev: VOICE_SETTINGS_REV,
  engine: 'auto',
  personaId: 'jarvis',
  voice: JARVIS.voice,
  speed: JARVIS.speed,
  instructions: JARVIS.instructions,
  language: 'auto',
  replyModel: 'quick',
  mode: 'handsFree',
  bargeIn: true,
  browserVoice: '',
  soul: DEFAULT_SOUL,
  idleMinutes: 10,
  fastPath: true
}

const oneOf = <T extends string>(v: unknown, list: readonly T[], fallback: T): T =>
  typeof v === 'string' && (list as readonly string[]).includes(v) ? (v as T) : fallback

export function clampSpeed(v: unknown): number {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 1
  return Math.round(Math.max(VOICE_SPEED_MIN, Math.min(VOICE_SPEED_MAX, n)) * 100) / 100
}

export function sanitizeVoiceSettings(input: unknown): KwamiVoiceSettings {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const d = DEFAULT_VOICE_SETTINGS
  return {
    rev: VOICE_SETTINGS_REV,
    engine: oneOf(o.engine, ['auto', 'openai', 'browser'] as const, d.engine),
    personaId: oneOf(o.personaId, VOICE_PERSONA_IDS, d.personaId),
    voice: isKwamiVoice(o.voice) ? o.voice : d.voice,
    speed: o.speed === undefined ? d.speed : clampSpeed(o.speed),
    instructions: typeof o.instructions === 'string' ? o.instructions.trim().slice(0, VOICE_INSTRUCTIONS_MAX) : d.instructions,
    language: oneOf(o.language, VOICE_LANGUAGES, d.language),
    replyModel: oneOf(o.replyModel, ['quick', 'chat'] as const, d.replyModel),
    mode: oneOf(o.mode, ['handsFree', 'pushToTalk'] as const, d.mode),
    bargeIn: typeof o.bargeIn === 'boolean' ? o.bargeIn : d.bargeIn,
    browserVoice: typeof o.browserVoice === 'string' ? o.browserVoice.slice(0, 200) : d.browserVoice,
    soul: o.soul === undefined ? d.soul : sanitizeSoul(o.soul),
    idleMinutes: typeof o.idleMinutes === 'number' && (VOICE_IDLE_MINUTES as readonly number[]).includes(o.idleMinutes) ? o.idleMinutes : d.idleMinutes,
    fastPath: typeof o.fastPath === 'boolean' ? o.fastPath : d.fastPath
  }
}

/** Pick a persona: it brings its voice, speed and delivery. `custom` keeps the fields. */
export function withPersona(s: KwamiVoiceSettings, id: VoicePersonaId): KwamiVoiceSettings {
  const p = personaById(id)
  if (!p) return { ...s, personaId: 'custom' }
  return { ...s, personaId: id, voice: p.voice, speed: p.speed, instructions: p.instructions }
}

/** A hand edit to the voice, speed or delivery leaves the persona → `custom`. */
export function withVoiceEdit(
  s: KwamiVoiceSettings,
  patch: Partial<Pick<KwamiVoiceSettings, 'voice' | 'speed' | 'instructions'>>
): KwamiVoiceSettings {
  const next = sanitizeVoiceSettings({ ...s, ...patch })
  const p = personaById(next.personaId)
  const matches = !!p && p.voice === next.voice && p.speed === next.speed && p.instructions === next.instructions
  return { ...next, personaId: matches ? next.personaId : 'custom' }
}

/** What the TTS model is told: the persona's delivery, then the soul's tone. */
export function ttsInstructions(s: KwamiVoiceSettings, soulStyle: string): string {
  return [s.instructions.trim(), soulStyle.trim()].filter(Boolean).join(' ').slice(0, VOICE_INSTRUCTIONS_MAX)
}
