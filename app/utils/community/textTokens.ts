// Social text tokenizer shared by post bodies and comment threads: splits a
// body into plain text, @mentions, and #hashtags so the UI can link them.
// Charset matches the DB-side mention parser (0044) — keep in step.

export interface SocialToken {
  key: string
  text: string
  type: 'text' | 'mention' | 'hashtag'
}

const TOKEN_PATTERN = /([@#][\p{L}\p{N}_][\p{L}\p{N}_.-]*)/gu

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
