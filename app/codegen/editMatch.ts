// Finding the text an edit_file means.
//
// A missed old_string costs a whole round (the failure, a re-read, the retry), and most
// misses are not wrong edits: the file has CRLF endings the model cannot see, the model
// copied read_file's line-number prefixes, or it re-typed a block one indent level off. Each
// is resolved here, and only when it identifies ONE place in the file; anything looser is a
// miss, answered with the real lines so that the retry is the last one.

import { sourceExcerpt } from './moduleSyntax'

export interface EditMatch {
  /** The text as it really is in the file, and the replacement adapted to it. */
  oldStr: string
  newStr: string
  hits: number[]
  /** What was adapted, for the model to read; empty for an exact match. */
  note: string
}

function occurrences(code: string, text: string): number[] {
  const hits: number[] = []
  for (let i = code.indexOf(text); i !== -1; i = code.indexOf(text, i + text.length)) hits.push(i)
  return hits
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0]

const LINE_PREFIX = /^\s*\d+→/
function stripLinePrefixes(text: string): string | null {
  const lines = text.split('\n')
  if (!lines.every((l) => !l.trim() || LINE_PREFIX.test(l))) return null
  return lines.map((l) => l.replace(LINE_PREFIX, '')).join('\n')
}

/** Move `text` from the indentation the model typed to the file's, or null when the two do
 *  not map onto each other one to one. */
function reindent(text: string, typed: readonly string[], actual: readonly string[]): string | null {
  const map = new Map<string, string>()
  for (let i = 0; i < typed.length; i++) {
    if (!typed[i]!.trim()) continue
    const from = indentOf(typed[i]!)
    const to = indentOf(actual[i]!)
    if (map.has(from) && map.get(from) !== to) return null
    map.set(from, to)
  }
  const known = [...map.keys()].sort((a, b) => b.length - a.length)
  return text.split('\n').map((line) => {
    if (!line.trim()) return line
    const indent = indentOf(line)
    const base = known.find((k) => indent.startsWith(k))
    return base === undefined ? line : map.get(base)! + line.slice(base.length)
  }).join('\n')
}

function matchIgnoringIndent(code: string, oldStr: string, newStr: string): EditMatch | null {
  // Whole lines only, and enough of them to mean one place.
  const typed = oldStr.replace(/^\n+|\n+$/g, '').split('\n')
  const wanted = typed.map((l) => l.trim())
  if (wanted.join('').length < 8) return null
  const lines = code.split('\n')
  let at = -1
  for (let i = 0; i + wanted.length <= lines.length; i++) {
    if (!wanted.every((w, j) => lines[i + j]!.trim() === w)) continue
    if (at >= 0) return null
    at = i
  }
  if (at < 0) return null
  const actual = lines.slice(at, at + wanted.length)
  const next = reindent(newStr.replace(/^\n+|\n+$/g, ''), typed, actual)
  if (next === null) return null
  const start = lines.slice(0, at).reduce((n, l) => n + l.length + 1, 0)
  return { oldStr: actual.join('\n'), newStr: next, hits: [start], note: `(Matched at line ${at + 1} ignoring indentation; the new text uses the file's.)` }
}

/** Where `oldStr` is in `code`, or null. Every exact occurrence is reported: whether more
 *  than one is acceptable is the caller's question. */
export function locateEdit(code: string, oldStr: string, newStr: string): EditMatch | null {
  const exact = occurrences(code, oldStr)
  if (exact.length) return { oldStr, newStr, hits: exact, note: '' }

  const crlf = code.includes('\r\n')
  const toFile = (t: string) => (crlf ? t.replace(/\r?\n/g, '\r\n') : t.replace(/\r\n/g, '\n'))
  const plain = stripLinePrefixes(oldStr)
  const candidates: [string, string, string][] = [[toFile(oldStr), toFile(newStr), '']]
  if (plain !== null) candidates.push([toFile(plain), toFile(stripLinePrefixes(newStr) ?? newStr), '(Line-number prefixes were removed from old_string.)'])
  for (const [o, n, note] of candidates) {
    const hits = o ? occurrences(code, o) : []
    if (hits.length) return { oldStr: o, newStr: n, hits, note }
  }
  // Offsets below are over "\n" text, so a CRLF file stops here.
  if (crlf) return null
  const [o, n] = candidates[candidates.length - 1]!
  return matchIgnoringIndent(code, o, n)
}

const EXCERPT_MAX_LINES = 30

/** The numbered lines of `code` that look most like `oldStr`, or '' when nothing does. */
export function nearestExcerpt(code: string, oldStr: string): string {
  const wanted = (stripLinePrefixes(oldStr) ?? oldStr).split('\n').map((l) => l.trim()).filter((l) => l.length >= 6)
  if (!wanted.length) return ''
  const lines = code.split('\n').map((l) => l.trim())
  const set = new Set(wanted)
  const span = Math.min(oldStr.split('\n').length, EXCERPT_MAX_LINES)
  let best = 0
  let at = -1
  let inWindow = 0
  for (let i = 0; i < lines.length; i++) {
    if (set.has(lines[i]!)) inWindow++
    if (i >= span && set.has(lines[i - span]!)) inWindow--
    if (inWindow > best) { best = inWindow; at = Math.max(0, i - span + 1) }
  }
  if (at < 0) {
    // No line survives whole: look for the longest one's opening words.
    const longest = wanted.reduce((a, b) => (b.length > a.length ? b : a))
    const head = longest.slice(0, Math.max(6, Math.floor(longest.length / 2)))
    at = lines.findIndex((l) => l.includes(head))
  }
  return at < 0 ? '' : sourceExcerpt(code, at + 1, 2, span)
}
