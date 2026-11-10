// What Kwami SAYS out of what the Copilot WRITES — pure, DOM-free, incremental.
//
// The Copilot answers in markdown, streamed a few characters at a time. Speech wants
// plain sentences, as early as possible, in chunks big enough to sound natural:
//
//   - code fences, tables and horizontal rules are SHOWN in the chat, never read;
//   - links are read by their label, bare URLs dropped, emphasis/inline-code markers
//     stripped, headings and list items become sentences of their own;
//   - the FIRST chunk goes out as soon as one sentence is complete (time-to-first-word
//     is the latency people feel); later sentences are merged up to `minChars` so each
//     text-to-speech request carries a phrase, not a word — fewer requests, better
//     prosody;
//   - a run-on sentence is split at a comma or space before `maxChunkChars`;
//   - after `capChars` of speech the rest stays on screen: one `tail` line says so.
//
// A partial line is committed only up to its last sentence boundary and only when it
// can't be the start of structure (a fence, a table row) — so `**bo` never becomes
// "bo" and a half-received fence never gets read.

export interface SpeechChunkerOptions {
  /** Merge later sentences until a chunk has at least this many characters. */
  minChars?: number
  /** Split a sentence that runs longer than this. */
  maxChunkChars?: number
  /** Total characters spoken for one answer; the rest is left on screen. */
  capChars?: number
  /** Said once when the cap cuts the answer short (localised by the caller). */
  tail?: string
}

export const SPEECH_MIN_CHARS = 80
export const SPEECH_MAX_CHUNK_CHARS = 360
export const SPEECH_CAP_CHARS = 1200

export interface SpeechChunker {
  /** Feed raw markdown; returns chunks that are ready to speak. */
  push(delta: string): string[]
  /** The text is complete (or paused for a tool): speak what is held. */
  flush(): string[]
  /** Characters handed out so far (tail excluded). */
  readonly spokenChars: number
  /** The cap was hit — nothing more will be emitted. */
  readonly capped: boolean
}

const FENCE = /^(```|~~~)/
const TABLE_ROW = /^\|/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/
const HR = /^(-{3,}|\*{3,}|_{3,})$/
const HEADING = /^#{1,6}\s+/
const BULLET = /^\s*([-*+•]|\d{1,3}[.)])\s+/
const QUOTE = /^\s*>\s?/
/** Words whose trailing period isn't the end of a sentence. */
const ABBREVIATIONS = new Set(['e.g', 'i.e', 'mr', 'mrs', 'ms', 'dr', 'vs', 'etc', 'approx', 'sr', 'jr', 'st', 'no', 'fig'])

/** Inline markdown → the words a person would read aloud. */
export function cleanInline(text: string): string {
  return text
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/<https?:\/\/[^>]+>/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/`/g, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/~~(.+?)~~/g, '$1')
    .replace(/(^|[^\w*])\*(?!\s)([^*\n]+?)\*(?![\w*])/g, '$1$2')
    .replace(/(^|[^\w_])_(?!\s)([^_\n]+?)_(?![\w_])/g, '$1$2')
    .replace(/\*\*|__/g, '')
    .replace(/<\/?[a-z][^>]*>/gi, '')
    .replace(/[ \t]+/g, ' ')
}

/**
 * Index just past the last sentence boundary in `text` (0 when there is none):
 * terminal punctuation (with closing quotes/brackets) followed by whitespace, or a
 * newline. Abbreviations and single initials don't end sentences.
 */
export function lastSentenceBoundary(text: string): number {
  let best = 0
  const re = /[.!?…]+["'”’)\]]*(?=\s)|\n/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text))) {
    if (m[0] !== '\n' && m[0].startsWith('.') && isAbbreviation(text, m.index)) continue
    best = m.index + m[0].length
  }
  return best
}

function isAbbreviation(text: string, dotAt: number): boolean {
  const before = text.slice(Math.max(0, dotAt - 8), dotAt)
  const word = /([A-Za-z.]+)$/.exec(before)?.[1]?.toLowerCase()
  if (!word) return false
  if (ABBREVIATIONS.has(word)) return true
  // "J. R. R." — a lone initial.
  return /^[a-z]$/i.test(word) && /[A-Z]/.test(before.slice(-1))
}

/** Split prose into complete sentences + the incomplete rest. */
function splitSentences(prose: string): { sentences: string[], rest: string } {
  const sentences: string[] = []
  let from = 0
  const re = /[.!?…]+["'”’)\]]*(?=\s)|\n/g
  let m: RegExpExecArray | null
  while ((m = re.exec(prose))) {
    if (m[0] !== '\n' && m[0].startsWith('.') && isAbbreviation(prose, m.index)) continue
    const end = m.index + m[0].length
    const s = prose.slice(from, end).replace(/\s+/g, ' ').trim()
    if (s) sentences.push(s)
    from = end
  }
  return { sentences, rest: prose.slice(from) }
}

/** Cut a run-on sentence into pieces ≤ max, preferring commas, then spaces. */
function splitLong(sentence: string, max: number): string[] {
  const out: string[] = []
  let s = sentence
  while (s.length > max) {
    const window = s.slice(0, max)
    let cut = Math.max(window.lastIndexOf(', '), window.lastIndexOf('; '))
    if (cut > max * 0.4) cut += 1
    else cut = window.lastIndexOf(' ')
    if (cut <= 0) cut = max
    out.push(s.slice(0, cut).trim())
    s = s.slice(cut).trim()
  }
  if (s) out.push(s)
  return out
}

export function createSpeechChunker(opts: SpeechChunkerOptions = {}): SpeechChunker {
  const minChars = opts.minChars ?? SPEECH_MIN_CHARS
  const maxChunk = opts.maxChunkChars ?? SPEECH_MAX_CHUNK_CHARS
  const cap = opts.capChars ?? SPEECH_CAP_CHARS
  const tail = opts.tail?.trim() ?? ''
  /** Markdown not yet turned into prose (the current partial line). */
  let raw = ''
  /** Clean prose waiting to be cut into sentences. */
  let prose = ''
  /** Sentences held to grow the next chunk. */
  let held = ''
  let inFence = false
  /** Part of the current line was already committed — its start isn't a line start. */
  let midLine = false
  let emitted = 0
  let spoken = 0
  let capped = false

  function handleLine(line: string) {
    const lineStart = !midLine
    midLine = false
    const trimmed = line.trim()
    if (lineStart && FENCE.test(trimmed)) {
      inFence = !inFence
      prose += '\n'
      return
    }
    if (inFence) return
    if (lineStart && (TABLE_ROW.test(trimmed) || (trimmed.includes('|') && TABLE_RULE.test(trimmed)))) return
    if (lineStart && HR.test(trimmed)) {
      prose += '\n'
      return
    }
    if (!trimmed) {
      prose += '\n'
      return
    }
    let text = line
    let structural = false
    if (lineStart) {
      if (HEADING.test(text)) {
        text = text.replace(HEADING, '')
        structural = true
      } else if (BULLET.test(text)) {
        text = text.replace(BULLET, '')
        structural = true
      }
      text = text.replace(QUOTE, '')
    }
    let clean = cleanInline(text).trim()
    if (!clean) return
    // A heading or list item is a sentence even without a full stop — give it one so
    // the voice pauses instead of running two items together.
    if (structural && !/[.!?…:;]["'”’)\]]*$/.test(clean)) clean += '.'
    prose += clean + '\n'
  }

  function commitPartial() {
    if (inFence || !raw) return
    const head = midLine ? raw : raw.trimStart()
    // The start of a line that could still become a fence or a table row waits for its newline.
    if (!midLine && (/^(`{1,3}|~{1,3})/.test(head) || head.startsWith('|'))) return
    // A list marker ("1. ") is not the end of a sentence: search after it.
    const marker = midLine ? 0 : (HEADING.exec(raw) ?? BULLET.exec(raw) ?? QUOTE.exec(raw))?.[0].length ?? 0
    const found = lastSentenceBoundary(raw.slice(marker))
    if (found <= 0) return
    let cut = marker + found
    // Take the whitespace after the boundary too, so the next words keep their space.
    while (cut < raw.length && /\s/.test(raw[cut]!)) cut++
    let part = raw.slice(0, cut)
    if (!midLine) {
      part = part.replace(HEADING, '').replace(BULLET, '').replace(QUOTE, '')
    }
    prose += cleanInline(part)
    raw = raw.slice(cut)
    midLine = true
  }

  function emit(out: string[], chunk: string) {
    if (capped || !chunk) return
    if (spoken + chunk.length > cap) {
      capped = true
      if (tail) out.push(tail)
      return
    }
    spoken += chunk.length
    emitted++
    out.push(chunk)
  }

  function drain(final: boolean): string[] {
    const out: string[] = []
    if (capped) {
      prose = ''
      held = ''
      return out
    }
    const { sentences, rest } = splitSentences(prose)
    prose = rest
    if (final && prose.trim()) {
      sentences.push(prose.replace(/\s+/g, ' ').trim())
      prose = ''
    }
    for (const sentence of sentences) {
      for (const piece of splitLong(sentence, maxChunk)) {
        held = held ? `${held} ${piece}` : piece
        // First chunk: one sentence is enough. Later: grow to minChars.
        if (emitted === 0 || held.length >= minChars) {
          emit(out, held)
          held = ''
          if (capped) return out
        }
      }
    }
    if (final && held) {
      emit(out, held)
      held = ''
    }
    return out
  }

  return {
    push(delta) {
      if (capped || !delta) return []
      raw += delta
      let nl: number
      while ((nl = raw.indexOf('\n')) >= 0) {
        const line = raw.slice(0, nl)
        raw = raw.slice(nl + 1)
        handleLine(line)
      }
      commitPartial()
      return drain(false)
    },
    flush() {
      if (capped) return []
      if (raw) {
        const line = raw
        raw = ''
        handleLine(line)
      }
      return drain(true)
    },
    get spokenChars() {
      return spoken
    },
    get capped() {
      return capped
    }
  }
}

/** One-shot: a whole markdown answer → the chunks Kwami would say. */
export function speakableChunks(markdown: string, opts?: SpeechChunkerOptions): string[] {
  const c = createSpeechChunker(opts)
  return [...c.push(markdown), ...c.flush()]
}

/**
 * The new text since `prev` — or a reset when the text was REPLACED rather than
 * extended (a mirrored run re-painted the turn from a checkpoint).
 */
export function textDelta(prev: string, next: string): { delta: string, reset: boolean } {
  if (next.startsWith(prev)) return { delta: next.slice(prev.length), reset: false }
  return { delta: next, reset: true }
}
