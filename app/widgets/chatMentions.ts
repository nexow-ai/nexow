// Composer triggers for the widget builder chat: a leading "/" opens the command
// palette, an "@" after whitespace completes a file of the widget's tree or a
// connection. Pure string functions over (text, caret) so the composer, the palette
// and the tests agree on exactly when a palette is open and what a pick replaces.

export type ChatTriggerKind = 'slash' | 'mention'

export interface ChatTrigger {
  kind: ChatTriggerKind
  /** What was typed after the trigger character, up to the caret. */
  query: string
  /** [start, end) of the trigger + query in `text` (start is the "/" or "@"). */
  range: [number, number]
}

/**
 * The trigger the caret is sitting in, if any. "/" counts only at column 0 of the
 * draft (a slash elsewhere is prose); "@" only at the start or after whitespace, and
 * only while the token has no whitespace in it.
 */
export function extractTrigger(text: string, caret: number): ChatTrigger | null {
  const at = Math.max(0, Math.min(caret, text.length))
  const before = text.slice(0, at)
  if (before.startsWith('/')) {
    const token = before.slice(1)
    if (!/\s/.test(token)) return { kind: 'slash', query: token, range: [0, at] }
  }
  const start = before.lastIndexOf('@')
  if (start < 0) return null
  if (start > 0 && !/\s/.test(before[start - 1]!)) return null
  const token = before.slice(start + 1)
  if (/\s/.test(token)) return null
  return { kind: 'mention', query: token, range: [start, at] }
}

/** Replace the trigger range with `replacement` (plus a trailing space) and place the caret after it. */
export function applyCompletion(text: string, range: [number, number], replacement: string): { text: string; caret: number } {
  const head = text.slice(0, range[0])
  const tail = text.slice(range[1])
  const insert = `${replacement} `
  return { text: `${head}${insert}${tail}`, caret: head.length + insert.length }
}

export interface MentionCandidate {
  kind: 'file' | 'venue'
  /** What gets inserted (file path, or `@venue` id). */
  value: string
  label: string
  hint?: string
}

function basename(p: string): string {
  const i = p.lastIndexOf('/')
  return i >= 0 ? p.slice(i + 1) : p
}

/** Rank by prefix match, then basename substring, then path substring. */
export function rankMentions(query: string, items: readonly MentionCandidate[], limit = 8): MentionCandidate[] {
  const q = query.trim().toLowerCase()
  const score = (c: MentionCandidate): number => {
    const v = c.value.toLowerCase()
    const l = c.label.toLowerCase()
    if (!q) return 1
    if (v.startsWith(q) || l.startsWith(q)) return 3
    if (basename(v).includes(q)) return 2
    if (v.includes(q) || l.includes(q)) return 1
    return 0
  }
  return items
    .map((c, i) => ({ c, s: score(c), i }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.c)
}

const MENTION_RE = /(^|\s)@([^\s@]+)/g

/** The file paths of `paths` the draft mentions as `@path` (exact match only). */
export function mentionedFilesIn(text: string, paths: readonly string[]): string[] {
  const set = new Set(paths)
  const out: string[] = []
  for (const m of text.matchAll(MENTION_RE)) {
    const p = m[2]!.replace(/[.,;:!?)]+$/, '')
    if (set.has(p) && !out.includes(p)) out.push(p)
  }
  return out
}

/** The venue ids the draft mentions as `@venue`. */
export function mentionedVenuesIn(text: string, venueIds: readonly string[]): string[] {
  return mentionedFilesIn(text, venueIds)
}
