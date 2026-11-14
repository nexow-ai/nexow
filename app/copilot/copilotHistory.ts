// Map a Copilot transcript onto Anthropic message params.
//
// Every send re-transmits this array as `messages`. Anthropic hard-400s when two
// user (or two assistant) turns sit next to each other, so a hole in the mapping
// is not a slightly worse prompt — it is a failed turn. The UI used to drop any
// assistant bubble that had no answer TEXT: a turn that only reasoned, a turn
// that errored, a leftover running stub. The next send then went out as
// [user, user], which the provider rejects; the platform path remapped some of
// those failures to "AI unavailable".

import { appStateBlock } from './appStateSummary'
import { assistantText, type CopilotMessage, type CopilotPart } from './copilotTypes'

/** Cap on inlined data-attachment text, matching the composer's previous limit. */
export const MAX_DATA_INLINE = 20_000

export type CopilotHistoryMessage = { role: 'user' | 'assistant', content: unknown }

function isEmptyContent(content: unknown): boolean {
  if (typeof content === 'string') return !content.trim()
  if (Array.isArray(content)) return content.length === 0
  return content == null
}

function asBlocks(content: unknown): unknown[] {
  if (Array.isArray(content)) return content
  if (typeof content === 'string' && content.trim()) return [{ type: 'text', text: content }]
  return []
}

function concatContent(a: unknown, b: unknown): unknown {
  return [...asBlocks(a), ...asBlocks(b)]
}

function userBlocks(parts: CopilotPart[] | undefined): unknown[] {
  const blocks: unknown[] = []
  for (const part of parts ?? []) {
    if (part.type === 'text') {
      if (part.text.trim()) blocks.push({ type: 'text', text: part.text })
      continue
    }
    const att = part.attachment
    if (att.kind === 'image') {
      const comma = att.url.indexOf(',')
      const data = comma >= 0 ? att.url.slice(comma + 1) : att.url
      blocks.push({ type: 'image', source: { type: 'base64', media_type: att.mediaType || 'image/png', data } })
    } else {
      const bodyText = (att.text ?? '').slice(0, MAX_DATA_INLINE)
      blocks.push({ type: 'text', text: `Attached file ${att.name} (${att.mediaType}):\n${bodyText}` })
    }
  }
  return blocks
}

function assistantFallback(m: CopilotMessage): string {
  const thinking = (m.events ?? [])
    .filter((e): e is Extract<NonNullable<CopilotMessage['events']>[number], { type: 'thinking' }> => e.type === 'thinking')
    .map((e) => e.text)
    .join('\n')
    .trim()
  if (thinking) return thinking
  const err = (m.events ?? []).find((e) => e.type === 'error')
  if (err && err.type === 'error' && err.message.trim()) return err.message
  if (m.status === 'error') return 'The previous turn failed.'
  if (m.status === 'running') return '(The assistant is still working on the previous turn.)'
  return ''
}

/**
 * The conversation as the model should see it. Consecutive same-role turns are
 * merged so a hole in the transcript can never become an illegal request.
 */
export function buildCopilotHistory(upto: CopilotMessage[]): CopilotHistoryMessage[] {
  const out: CopilotHistoryMessage[] = []

  const push = (role: 'user' | 'assistant', content: unknown) => {
    if (isEmptyContent(content)) return
    const prev = out[out.length - 1]
    if (prev && prev.role === role) {
      prev.content = concatContent(prev.content, content)
      return
    }
    out.push({ role, content })
  }

  for (const m of upto) {
    if (m.summary) {
      push('user', [{ type: 'text', text: `<conversation_summary>\n${m.summary.text}\n</conversation_summary>` }])
      continue
    }
    if (m.role === 'user') {
      const blocks = userBlocks(m.parts)
      push('user', m.context && Array.isArray(blocks)
        ? [{ type: 'text', text: appStateBlock(m.context) }, ...blocks]
        : blocks)
      continue
    }
    const text = assistantText(m)
    push('assistant', text || assistantFallback(m))
  }
  return out
}
