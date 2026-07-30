// Social text tokenizer shared by post bodies and comment threads: splits a
// body into plain text, http(s) links, @mentions, and #hashtags so the UI can
// link them. Charset matches the DB-side mention parser (0044) — keep in step.
//
// URLs are matched FIRST in the alternation: a URL routinely contains '@' and
// '#' (fragments, paths), and without precedence the old pattern chopped
// "…/page#section" into a fake hashtag.

export interface SocialToken {
  key: string
  text: string
  type: 'text' | 'mention' | 'hashtag' | 'link'
}

const TOKEN_PATTERN = /(https?:\/\/[^\s<>]+)|([@#][\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu

/** Trailing punctuation is prose, not address: "see https://a.ch/x." links to
 *  /x — the sentence keeps its full stop. Unpaired closing brackets are shed
 *  the same way, while Wikipedia-style "…_(disambiguation)" URLs keep theirs. */
function trimUrlTail(raw: string): string {
  let url = raw
  for (;;) {
    const last = url[url.length - 1] ?? ''
    if ('.,;:!?…\'"'.includes(last)) { url = url.slice(0, -1); continue }
    if (last === ')' && !url.includes('(')) { url = url.slice(0, -1); continue }
    if (last === ']' && !url.includes('[')) { url = url.slice(0, -1); continue }
    if (last === '}' && !url.includes('{')) { url = url.slice(0, -1); continue }
    break
  }
  return url
}

/** A trimmed match still has to be a real address ("https://" alone is prose). */
function isLinkable(url: string): boolean {
  return /^https?:\/\/[^\s/]+\.[^\s/]+/i.test(url)
}

/** The @mention being typed at the end of the draft (autocomplete trigger), or
 *  null. Only fires when the token trails the text — the common typing case —
 *  and is preceded by whitespace or the start of the draft. */
export function extractMentionQuery(text: string): string | null {
  const match = /(^|\s)@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)$/u.exec(text)
  return match?.[2] ?? null
}

/** First shareable http(s) URL in a draft (trailing punctuation shed), or null.
 *  This is what the composer offers to unfurl into a link-preview card. */
export function extractFirstLink(text: string): string | null {
  for (const match of text.matchAll(TOKEN_PATTERN)) {
    if (!match[1]) continue
    const url = trimUrlTail(match[1])
    if (isLinkable(url)) return url
  }
  return null
}

export function tokenizeSocialText(body: string): SocialToken[] {
  const parts: SocialToken[] = []
  let lastIndex = 0
  let index = 0

  const pushText = (text: string) => {
    if (text) parts.push({ key: `text-${index++}`, text, type: 'text' })
  }

  for (const match of body.matchAll(TOKEN_PATTERN)) {
    const start = match.index ?? 0
    const text = match[0]
    if (start > lastIndex) pushText(body.slice(lastIndex, start))
    lastIndex = start + text.length
    if (match[1]) {
      const url = trimUrlTail(text)
      if (isLinkable(url)) {
        parts.push({ key: `link-${index++}`, text: url, type: 'link' })
        pushText(text.slice(url.length))
      } else {
        pushText(text)
      }
      continue
    }
    parts.push({ key: `${text}-${index++}`, text, type: text.startsWith('@') ? 'mention' : 'hashtag' })
  }

  if (lastIndex < body.length) pushText(body.slice(lastIndex))

  return parts.length ? parts : [{ key: 'text-0', text: body, type: 'text' }]
}
