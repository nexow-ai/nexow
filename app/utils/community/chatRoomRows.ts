// Row layout for a chat-room thread: day separators + consecutive-run
// grouping, duplicated (not shared) from chatRows.ts on purpose — that
// helper's `content: BubbleContent` step calls parseBody(), which sniffs
// image URLs out of a DM's plain-text body. Chat-room messages carry a
// structured kind/media_url and never need that step, so this is a small,
// deliberate fork rather than bending the DM-specific helper to a second job.
// A shared-core extraction is a non-blocking future simplification.

import type { ChatRoomMessage } from '~/composables/community/useChatRoomChat'

export const GROUP_GAP_MS = 5 * 60_000

export function dayKey(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

export type ChatRoomRow =
  | { kind: 'date', id: string, at: string }
  | {
      kind: 'msg'
      id: string
      message: ChatRoomMessage
      mine: boolean
      firstOfGroup: boolean
      lastOfGroup: boolean
      /** Landed while the thread was on screen — only these animate in. */
      animate: boolean
    }

export function buildChatRoomRows(
  items: readonly ChatRoomMessage[],
  options: { viewerId: string | null, openedAt: number }
): ChatRoomRow[] {
  const rows: ChatRoomRow[] = []
  let lastDay = ''
  let prev: ChatRoomMessage | null = null

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    const day = dayKey(item.createdAt)
    if (day !== lastDay) {
      rows.push({ kind: 'date', id: `d-${day}`, at: item.createdAt })
      lastDay = day
      // A separator always breaks the run above it.
      prev = null
    }
    const next = items[i + 1]

    const samePrev = !!prev && prev.senderId === item.senderId
      && Date.parse(item.createdAt) - Date.parse(prev.createdAt) < GROUP_GAP_MS
    const sameNext = !!next && next.senderId === item.senderId
      && dayKey(next.createdAt) === day
      && Date.parse(next.createdAt) - Date.parse(item.createdAt) < GROUP_GAP_MS

    rows.push({
      kind: 'msg',
      id: item.id,
      message: item,
      mine: !!options.viewerId && item.senderId === options.viewerId,
      firstOfGroup: !samePrev,
      lastOfGroup: !sameNext,
      animate: Date.parse(item.createdAt) > options.openedAt
    })
    prev = item
  }

  return rows
}
