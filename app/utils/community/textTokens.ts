// Social text tokenizer shared by post bodies and comment threads: splits a
// body into plain text, @mentions, and #hashtags so the UI can link them.
// Charset matches the DB-side mention parser (0044) — keep in step.

export interface SocialToken {
  key: string
  text: string
  type: 'text' | 'mention' | 'hashtag'
}

const TOKEN_PATTERN = /([@#][\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu

/** The @mention being typed at the end of the draft (autocomplete trigger), or
 *  null. Only fires when the token trails the text — the common typing case —
 *  and is preceded by whitespace or the start of the draft. */
export function extractMentionQuery(text: string): string | null {
  const match = /(^|\s)@([\p{L}\p{N}_][\p{L}\p{N}_.-]*)$/u.exec(text)
  return match?.[2] ?? null
}

export function tokenizeSocialText(body: string): SocialToken[] {
  const parts: SocialToken[] = []
  let lastIndex = 0
  let index = 0

  for (const match of body.matchAll(TOKEN_PATTERN)) {
    const start = match.index ?? 0
    const text = match[0]
    if (start > lastIndex) {
      parts.push({ key: `text-${index++}`, text: body.slice(lastIndex, start), type: 'text' })
    }
    parts.push({ key: `${text}-${index++}`, text, type: text.startsWith('@') ? 'mention' : 'hashtag' })
    lastIndex = start + text.length
  }

  if (lastIndex < body.length) {
    parts.push({ key: `text-${index++}`, text: body.slice(lastIndex), type: 'text' })
  }

  return parts.length ? parts : [{ key: 'text-0', text: body, type: 'text' }]
}
