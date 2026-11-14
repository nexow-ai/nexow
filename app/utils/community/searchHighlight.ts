// Search results show WHY they matched: the query's words are marked inside the
// name, title or excerpt. Pure helpers — no DOM, no HTML strings (the template renders
// the segments, so nothing user-written is ever parsed as markup).

export interface HighlightSegment {
  text: string
  hit: boolean
}

/** The query's words, longest first (so "bitcoin" wins over "bit"), de-duplicated. */
export function queryTerms(query: string): string[] {
  const words = query
    .toLowerCase()
    .replace(/^[@#]/, '')
    .split(/\s+/)
    .map((w) => w.replace(/^[@#]+/, '').trim())
    .filter((w) => w.length >= 2)
  return [...new Set(words)].sort((a, b) => b.length - a.length)
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** `text` split into runs, with every case-insensitive occurrence of a term marked. */
export function highlightSegments(text: string, query: string): HighlightSegment[] {
  if (!text) return []
  const terms = queryTerms(query)
  if (!terms.length) return [{ text, hit: false }]
  const pattern = new RegExp(`(${terms.map(escapeRegExp).join('|')})`, 'gi')
  const segments: HighlightSegment[] = []
  let last = 0
  for (const match of text.matchAll(pattern)) {
    const at = match.index ?? 0
    if (at > last) segments.push({ text: text.slice(last, at), hit: false })
    segments.push({ text: match[0], hit: true })
    last = at + match[0].length
  }
  if (last < text.length) segments.push({ text: text.slice(last), hit: false })
  return segments
}

/**
 * A one-line window of `text` around its first match — a long post whose hit is in
 * the third paragraph should show the hit, not the opening words.
 */
export function excerptAround(text: string, query: string, max = 140): string {
  const flat = (text ?? '').replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  const terms = queryTerms(query)
  const lower = flat.toLowerCase()
  const at = terms.reduce((best, term) => {
    const i = lower.indexOf(term)
    return i >= 0 && (best < 0 || i < best) ? i : best
  }, -1)
  if (at < 0) return `${flat.slice(0, max - 1).trimEnd()}…`
  const start = Math.max(0, Math.min(at - Math.floor(max / 3), flat.length - max))
  const slice = flat.slice(start, start + max).trim()
  return `${start > 0 ? '…' : ''}${slice}${start + max < flat.length ? '…' : ''}`
}

/** Recent searches: newest first, case-insensitively de-duplicated, capped. */
export function pushRecentSearch(list: readonly string[], query: string, cap = 8): string[] {
  const clean = query.replace(/\s+/g, ' ').trim()
  if (clean.length < 2) return [...list]
  const lower = clean.toLowerCase()
  return [clean, ...list.filter((q) => q.toLowerCase() !== lower)].slice(0, cap)
}
