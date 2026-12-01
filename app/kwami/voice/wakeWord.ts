// "Hey Nexow" — recognising the wake word in a line of speech-to-text.
//
// Speech recognisers spell a word they don't know however it sounds: "Nexow" comes back
// as nexow, nexo, nexxo, nexou, and the greeting in front of it as hey / hi / ok / oye /
// hola. The old name "Kwami" (kwami, quami, kuami, kwame, guami, cuami…) still wakes it.
// The matcher accepts the name on its own or after a greeting, anywhere in the line, and
// hands back whatever was said AFTER it — so "Hey Nexow, open settings" wakes Nexow and
// carries "open settings" in as the first thing it hears.
//
// Plain module (no DOM): the browser engine (wakeWordBrowser.ts) and any future
// on-device engine feed it transcripts.

import { editDistance } from '~/copilot/appActions'

/** How the recogniser spells "Nexow" — and the legacy "Kwami" (lower case, accents stripped).
 *  ponytail: one-word spellings only; join a split like "next oh" in norm() if Chrome hears it so. */
export const WAKE_NAME_VARIANTS = [
  'nexow', 'nexo', 'nexou', 'nexxo', 'nexoh', 'nexso', 'neckso',
  'kwami', 'quami', 'kuami', 'kwame', 'kwamy', 'kwamie', 'qwami', 'qwamy', 'guami', 'cuami', 'cuamy', 'kuamy', 'kwammy', 'quamy', 'kwani'
] as const

/** Greetings that may come before the name ("hey nexow"). */
const GREETINGS = new Set(['hey', 'hi', 'hello', 'ok', 'okay', 'yo', 'oye', 'hola', 'ey', 'eh', 'ei', 'a'])

/** Short, common words that sit one edit away from the name and must NOT wake it. */
const NOT_THE_NAME = new Set(['kami', 'swami', 'tsunami', 'whammy', 'qatar', 'kwanza'])

function norm(text: string): string[] {
  return String(text ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .split(/\s+/)
    .filter(Boolean)
}

/** Whether one spoken word is the name. */
export function isWakeName(word: string): boolean {
  const w = norm(word)[0] ?? ''
  if (!w) return false
  if ((WAKE_NAME_VARIANTS as readonly string[]).includes(w)) return true
  if (NOT_THE_NAME.has(w)) return false
  // One edit away from the name (nexoww, kwamii), never for very short words.
  return w.length >= 4 && w.length <= 7 && (editDistance(w, 'nexow', 1) <= 1 || editDistance(w, 'kwami', 1) <= 1)
}

export interface WakeMatch {
  /** The words after the name ("open settings"), '' when the name stood alone. */
  rest: string
}

/**
 * Find the wake word in a transcript. Null when it isn't there. The name must be the
 * first word, or follow a greeting — "I told Nexow yesterday" is talk ABOUT Nexow, not
 * to it — unless the name is the whole line.
 */
export function matchWakeWord(transcript: string): WakeMatch | null {
  const raw = String(transcript ?? '').trim()
  const words = norm(raw)
  if (!words.length) return null
  for (let i = 0; i < words.length && i < 3; i++) {
    if (!isWakeName(words[i]!)) continue
    // Everything before the name must be greetings ("hey", "ok hey").
    if (!words.slice(0, i).every((w) => GREETINGS.has(w))) return null
    // The rest, as spoken (case and punctuation kept for the Copilot), after the name.
    const tail = raw.split(/\s+/).slice(i + 1).join(' ').replace(/^[\s,.:;!?-]+/, '').trim()
    return { rest: tail }
  }
  return null
}

/** A wake-word engine: listens while armed, reports a wake. Browser speech today, an
 *  on-device model can implement the same shape later. */
export interface WakeWordEngine {
  readonly kind: 'browser' | 'device'
  start(): void
  stop(): void
}

export interface WakeWordHandlers {
  onWake(match: WakeMatch): void
  /** The engine can't run (no permission, unsupported, too many failures). */
  onUnavailable(reason: 'unsupported' | 'denied' | 'failed'): void
}
