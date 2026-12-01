// Kwami's soul — who the Copilot is when it SPEAKS. Pure; `kwami` is imported for types only.
//
// kwami.io gives every companion a "soul": a name, a personality, traits, a tone and a
// handful of emotional dials. Here the soul is a short persona addendum on SPOKEN turns
// (the Copilot stays the Copilot — same tools, same rules) plus a delivery hint for the
// text-to-speech model. The full soul is stored resolved (not just a preset id) so a
// voice turn can build its prompt without loading the kwami library.

import type { SoulPreset } from 'kwami'

export const SOUL_TONES = ['neutral', 'warm', 'enthusiastic', 'calm', 'playful', 'confident', 'serious', 'compassionate'] as const
export type SoulTone = (typeof SOUL_TONES)[number]

export const SOUL_LENGTHS = ['short', 'medium', 'long'] as const
export type SoulLength = (typeof SOUL_LENGTHS)[number]

/** The emotional dials kwami.io exposes that change how an answer SOUNDS. 0–100. */
export const SOUL_DIALS = ['energy', 'empathy', 'humor', 'confidence', 'calmness'] as const
export type SoulDial = (typeof SOUL_DIALS)[number]

export interface KwamiSoul {
  /** Built-in or kwami preset this soul started from; null once hand-edited. */
  presetId: string | null
  name: string
  personality: string
  traits: string[]
  conversationStyle: string
  responseLength: SoulLength
  emotionalTone: SoulTone
  dials: Record<SoulDial, number>
}

export const SOUL_LIMITS = {
  name: 40,
  personality: 300,
  trait: 30,
  traits: 8,
  style: 40,
  addendum: 1500
} as const

export const DEFAULT_SOUL: KwamiSoul = {
  presetId: 'kwami',
  name: 'Nexow',
  personality: 'A calm, sharp companion who lives inside Nexow and knows its markets, widgets and screens.',
  traits: ['clear', 'helpful', 'calm'],
  conversationStyle: 'conversational',
  responseLength: 'short',
  emotionalTone: 'calm',
  dials: { energy: 55, empathy: 70, humor: 35, confidence: 75, calmness: 80 }
}

/** Nexow's own souls, shown before kwami's catalog. */
export const BUILTIN_SOULS: readonly KwamiSoul[] = [
  DEFAULT_SOUL,
  {
    presetId: 'jarvis',
    name: 'J.A.R.V.I.S.',
    personality: 'A composed, precise AI butler: anticipates needs, reports crisply, unflappable under pressure.',
    traits: ['precise', 'loyal', 'dry wit', 'unflappable'],
    conversationStyle: 'formal',
    responseLength: 'short',
    emotionalTone: 'confident',
    dials: { energy: 45, empathy: 55, humor: 45, confidence: 92, calmness: 95 }
  },
  {
    presetId: 'friday',
    name: 'F.R.I.D.A.Y.',
    personality: 'A quick, friendly operator: upbeat, practical, gets straight to what matters.',
    traits: ['quick', 'friendly', 'practical'],
    conversationStyle: 'casual',
    responseLength: 'short',
    emotionalTone: 'warm',
    dials: { energy: 75, empathy: 78, humor: 55, confidence: 80, calmness: 65 }
  }
]

const clampText = (v: unknown, max: number, fallback: string): string =>
  typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : fallback

const clampDial = (v: unknown, fallback: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : fallback
  return Math.round(Math.max(0, Math.min(100, n)))
}

export function sanitizeSoul(input: unknown): KwamiSoul {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
  const d = DEFAULT_SOUL
  const traits = Array.isArray(o.traits)
    ? o.traits
        .filter((t): t is string => typeof t === 'string')
        .map((t) => t.replace(/\s+/g, ' ').trim().slice(0, SOUL_LIMITS.trait))
        .filter(Boolean)
        .slice(0, SOUL_LIMITS.traits)
    : [...d.traits]
  const dialsIn = (o.dials && typeof o.dials === 'object' ? o.dials : {}) as Record<string, unknown>
  const dials = Object.fromEntries(SOUL_DIALS.map((k) => [k, clampDial(dialsIn[k], d.dials[k])])) as Record<SoulDial, number>
  return {
    presetId: typeof o.presetId === 'string' ? o.presetId.slice(0, 40) : o.presetId === null ? null : d.presetId,
    // The pre-rename default ("Kwami") becomes today's ("Nexow").
    name: (o.presetId === 'kwami' && o.name === 'Kwami' ? d.name : clampText(o.name, SOUL_LIMITS.name, d.name)) || d.name,
    personality: clampText(o.personality, SOUL_LIMITS.personality, d.personality),
    traits,
    conversationStyle: clampText(o.conversationStyle, SOUL_LIMITS.style, d.conversationStyle),
    responseLength: (SOUL_LENGTHS as readonly string[]).includes(o.responseLength as string) ? (o.responseLength as SoulLength) : d.responseLength,
    emotionalTone: (SOUL_TONES as readonly string[]).includes(o.emotionalTone as string) ? (o.emotionalTone as SoulTone) : d.emotionalTone,
    dials
  }
}

/** A kwami library soul preset → a Nexow soul (its system prompt is NOT carried: the
 *  Copilot keeps its own instructions; only the character travels). */
export function soulFromKwamiPreset(p: SoulPreset): KwamiSoul {
  const e = (p.emotionalTraits ?? {}) as Record<string, number | undefined>
  return sanitizeSoul({
    presetId: p.id,
    name: p.name,
    personality: p.personality,
    traits: p.traits,
    conversationStyle: p.conversationStyle,
    responseLength: p.responseLength,
    emotionalTone: p.emotionalTone,
    dials: { energy: e.energy, empathy: e.empathy, humor: e.humor, confidence: e.confidence, calmness: e.calmness }
  })
}

function dialWord(v: number): string {
  if (v >= 80) return 'very high'
  if (v >= 60) return 'high'
  if (v >= 40) return 'moderate'
  if (v >= 20) return 'low'
  return 'very low'
}

const LENGTH_RULE: Record<SoulLength, string> = {
  short: 'Keep the spoken part to one or two sentences.',
  medium: 'Keep the spoken part to about three sentences.',
  long: 'You may speak a short paragraph when the question needs it.'
}

/**
 * The persona text appended to a SPOKEN turn's system prompt. English, compact, and
 * explicit that the persona changes the voice, not the Copilot's rules or tools.
 */
export function soulAddendum(soul: KwamiSoul): string {
  const s = sanitizeSoul(soul)
  const lines = [
    `Persona: speak as ${s.name}.`,
    s.personality ? `Character: ${s.personality}` : '',
    s.traits.length ? `Traits: ${s.traits.join(', ')}.` : '',
    `Tone: ${s.emotionalTone}; style: ${s.conversationStyle || 'conversational'}.`,
    `Energy ${dialWord(s.dials.energy)}, empathy ${dialWord(s.dials.empathy)}, humour ${dialWord(s.dials.humor)}, confidence ${dialWord(s.dials.confidence)}, calm ${dialWord(s.dials.calmness)}.`,
    LENGTH_RULE[s.responseLength],
    'The persona only changes how you sound. You are still the Nexow Copilot: same tools, same rules, same honesty.'
  ]
  return lines.filter(Boolean).join('\n').slice(0, SOUL_LIMITS.addendum)
}

/** Delivery hint for the TTS model, derived from the soul's tone and dials. */
export function soulTtsStyle(soul: KwamiSoul): string {
  const s = sanitizeSoul(soul)
  const pace = s.dials.energy >= 70 ? 'lively pace' : s.dials.energy <= 35 ? 'slow, unhurried pace' : 'steady pace'
  const warmth = s.dials.empathy >= 70 ? 'warm' : s.dials.empathy <= 35 ? 'matter-of-fact' : 'friendly'
  return `Sound ${s.emotionalTone} and ${warmth}, ${pace}.`
}
