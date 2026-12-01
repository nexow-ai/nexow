// Pure rules for "is this being said TO Kwami?" — no LiveKit, no network, unit-tested.
//
// An order needs the wake word (or, in talk mode, to follow Kwami's own reply closely —
// a conversation, not a command line). Notes/silent modes never react to a stray mention
// without the wake word, and silent never speaks at all (see modeBehavior).

export type KwamiMode = 'off' | 'talk' | 'notes' | 'silent'

// Speech-to-text spells the name many ways; the old name "Kwami" still counts. Not bare
// "nexo": it's a Spanish word ("link") and this matches anywhere in the line.
const WAKE_RE = /\b(nexow|nexxo|kwami|kuami|quami|kwammi|kawami|kuwami|cuami)\b/i

/** How long after Kwami speaks the same person can answer without saying its name again. */
export const FOLLOW_UP_MS = 15_000

export function mentionsKwami(text: string): boolean {
  return WAKE_RE.test(text)
}

export interface AddressInput {
  text: string
  speakerId: string
  mode: KwamiMode
  /** When Kwami last spoke, and to whom it was replying. */
  lastKwamiSpokeAt: number | null
  lastReplyTo: string | null
  now: number
}

export function isAddressedToKwami(i: AddressInput): boolean {
  if (i.mode === 'off') return false
  if (mentionsKwami(i.text)) return true
  return i.mode === 'talk' && i.lastKwamiSpokeAt !== null && i.lastReplyTo === i.speakerId && i.now - i.lastKwamiSpokeAt <= FOLLOW_UP_MS
}

export interface ModeBehavior {
  /** Publishes an audio track and speaks replies out loud. */
  speaks: boolean
  /** Transcribes the call. */
  transcribes: boolean
  /** Replies to orders at all (silent shows them only to the speaker, as a private message). */
  replies: 'voice' | 'private' | 'none'
}

export function modeBehavior(mode: KwamiMode): ModeBehavior {
  switch (mode) {
    case 'talk': return { speaks: true, transcribes: true, replies: 'voice' }
    case 'notes': return { speaks: false, transcribes: true, replies: 'private' }
    case 'silent': return { speaks: false, transcribes: true, replies: 'private' }
    default: return { speaks: false, transcribes: false, replies: 'none' }
  }
}

/** Kwami's own words are never spoken back at length: keep voice replies short. */
export function forSpeech(reply: string, maxChars = 600): string {
  const plain = reply.replace(/[*_`#>]+/g, '').replace(/\s+/g, ' ').trim()
  if (plain.length <= maxChars) return plain
  const cut = plain.slice(0, maxChars)
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('? '), cut.lastIndexOf('! '))
  return (end > 200 ? cut.slice(0, end + 1) : cut).trim()
}
