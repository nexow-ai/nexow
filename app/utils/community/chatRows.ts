// Turning a flat message list into the rows a thread actually renders: day
// separators, consecutive-run flags, and the parsed body. Shared by the 1:1 DM
// and the group thread, which had drifted into two different-looking chats.
//
// Pure and generic over the message shape — each thread hands in a reader that
// maps its own row type onto ChatEntry. Day *labels* stay in the components,
// which have i18n; rows carry the timestamp instead.

import { jumboBody } from '~/utils/community/chatEmoji'
import type { DmAttachment } from '~/utils/community/dmMedia'
import { widgetShareHosts, widgetShareIn } from '~/utils/community/widgetShareUrl'
import { groupEventMarkOf, type GroupEventMark } from '~/utils/community/groupEvents'

/** The minimum a thread message must expose to be laid out. */
export interface ChatEntry {
  id: string
  senderId: string
  createdAt: string
  body: string
  /** Photos and videos sent with the message (0154). */
  attachments?: DmAttachment[]
  /** The author changed the text (0155). */
  editedAt?: string | null
  /** The author took the message back for everyone (0155). */
  deletedAt?: string | null
}

export interface BodySegment {
  type: 'text' | 'link'
  value: string
}

export interface BubbleContent {
  /** Emoji-only art: painted large and chrome-free instead of in a bubble. */
  jumbo: string | null
  segments: BodySegment[]
  images: string[]
  /** A picked sticker: the picture alone, painted with no bubble around it. */
  sticker?: string | null
  /** Private photos and videos, shown through signed URLs. */
  attachments?: DmAttachment[]
  /** Shown with an "edited" mark. */
  edited?: boolean
  /** Taken back for everyone: the bubble says so, and holds nothing else. */
  deleted?: boolean
  /** A widget sent privately (/ws/<id>, 0156): drawn as a card that opens it,
   *  with the message's other text as its title — the mobile app's shape. */
  widgetShare?: { shareId: string, title: string | null } | null
  /** A date added to the group calendar (0184): drawn as a card that opens
   *  the calendar on that day. */
  groupEvent?: GroupEventMark | null
}

export type ChatRow<T> =
  | { kind: 'date', id: string, at: string }
  | {
      kind: 'msg'
      id: string
      item: T
      entry: ChatEntry
      mine: boolean
      firstOfGroup: boolean
      lastOfGroup: boolean
      /** Landed while the thread was on screen — only these animate in. */
      animate: boolean
      content: BubbleContent
    }

/** Messages closer together than this from one sender collapse into a run. */
export const GROUP_GAP_MS = 5 * 60_000

const URL_RE = /(https?:\/\/[^\s]+)/g
const IMAGE_RE = /\.(png|jpe?g|gif|webp|avif|svg)(\?[^\s]*)?$/i
const TENOR_HOST_RE = /^https?:\/\/(?:media\d*\.|c\.)?tenor\.com\//i
const KLIPY_HOST_RE = /^https?:\/\/(?:[\w-]+\.)?klipy\.com\//i

/**
 * What marks a message as a sticker rather than a GIF. KLIPY serves both from
 * the same host with the same file names, so the kind cannot be read off the
 * URL: the picker appends this fragment when it sends one. A fragment never
 * reaches the server that serves the file, so an older client that knows
 * nothing about it still shows the picture — only inside a bubble.
 */
export const STICKER_MARK = '#sticker'

/** The body a picked sticker is sent as. */
export function stickerBody(url: string): string {
  return `${url}${STICKER_MARK}`
}

/** The sticker's picture when [body] is one marked sticker URL and nothing else. */
export function stickerOf(body: string): string | null {
  const text = body.trim()
  if (!text.endsWith(STICKER_MARK) || /\s/.test(text)) return null
  const url = text.slice(0, -STICKER_MARK.length)
  if (!/^https:\/\//i.test(url)) return null
  return IMAGE_RE.test(url) || TENOR_HOST_RE.test(url) || KLIPY_HOST_RE.test(url) ? url : null
}

export function dayKey(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

export function parseBody(body: string, shareHosts: readonly string[] = widgetShareHosts()): BubbleContent {
  const jumbo = jumboBody(body)
  if (jumbo) return { jumbo, segments: [], images: [] }
  const sticker = stickerOf(body)
  if (sticker) return { jumbo: null, segments: [], images: [], sticker }
  // "Send privately" writes `<title>\n<origin>/ws/<id>`: the link IS the message,
  // so it becomes the card rather than a raw URL under a title.
  const share = widgetShareIn(body, shareHosts)
  if (share) {
    return { jumbo: null, segments: [], images: [], widgetShare: { shareId: share.shareId, title: share.rest } }
  }
  // create_dm_group_event writes `📅 <title>\n#event:<id>:<from>:<to>`.
  const groupEvent = groupEventMarkOf(body)
  if (groupEvent) return { jumbo: null, segments: [], images: [], groupEvent }

  const images: string[] = []
  const segments: BodySegment[] = []
  let last = 0
  for (const match of body.matchAll(URL_RE)) {
    const url = match[0]
    const start = match.index ?? 0
    if (start > last) segments.push({ type: 'text', value: body.slice(last, start) })
    // An image URL becomes the preview below and is dropped from the text —
    // showing both the raw link and the picture read as a duplicated message.
    if (IMAGE_RE.test(url) || TENOR_HOST_RE.test(url) || KLIPY_HOST_RE.test(url)) images.push(url)
    else segments.push({ type: 'link', value: url })
    last = start + url.length
  }
  if (last < body.length) segments.push({ type: 'text', value: body.slice(last) })

  // Whitespace left stranded by a lifted image URL. Only tidied when something
  // was actually lifted, so plain text keeps whatever spacing it was sent with.
  if (images.length) {
    trimEdge(segments, 'end')
    trimEdge(segments, 'start')
  }

  return { jumbo: null, segments, images }
}

/** Drop, or right/left-trim, the text segment at one end of the list. */
function trimEdge(segments: BodySegment[], side: 'start' | 'end'): void {
  const index = side === 'end' ? segments.length - 1 : 0
  const segment = segments[index]
  if (!segment || segment.type !== 'text') return
  const value = side === 'end' ? segment.value.trimEnd() : segment.value.trimStart()
  if (value) segment.value = value
  else segments.splice(index, 1)
}

export function buildChatRows<T>(
  items: readonly T[],
  read: (item: T) => ChatEntry,
  options: { viewerId: string | null, openedAt: number }
): ChatRow<T>[] {
  const rows: ChatRow<T>[] = []
  let lastDay = ''
  let prev: ChatEntry | null = null

  const entries = items.map(read)
  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!
    const day = dayKey(entry.createdAt)
    if (day !== lastDay) {
      rows.push({ kind: 'date', id: `d-${day}`, at: entry.createdAt })
      lastDay = day
      // A separator always breaks the run above it.
      prev = null
    }
    const next = entries[i + 1]

    const samePrev = !!prev && prev.senderId === entry.senderId
      && Date.parse(entry.createdAt) - Date.parse(prev.createdAt) < GROUP_GAP_MS
    const sameNext = !!next && next.senderId === entry.senderId
      && dayKey(next.createdAt) === day
      && Date.parse(next.createdAt) - Date.parse(entry.createdAt) < GROUP_GAP_MS

    rows.push({
      kind: 'msg',
      id: entry.id,
      item: items[i]!,
      entry,
      mine: !!options.viewerId && entry.senderId === options.viewerId,
      firstOfGroup: !samePrev,
      lastOfGroup: !sameNext,
      animate: Date.parse(entry.createdAt) > options.openedAt,
      content: contentOf(entry)
    })
    prev = entry
  }

  return rows
}

/** What a row's bubble shows: the parsed body and attachments, marked when
 *  edited — or only the fact that it was deleted. */
function contentOf(entry: ChatEntry): BubbleContent {
  if (entry.deletedAt) return { jumbo: null, segments: [], images: [], deleted: true }
  const content = withAttachments(parseBody(entry.body), entry.attachments)
  return entry.editedAt ? { ...content, edited: true } : content
}

/** A body's content plus the message's own attachments. A photo sent with no
 *  text is a bubble of pictures, never an empty-text bubble — and never a
 *  sticker, even when the caption is a lone emoji. */
function withAttachments(content: BubbleContent, attachments: DmAttachment[] | undefined): BubbleContent {
  if (!attachments?.length) return content
  if (content.jumbo) {
    return { jumbo: null, segments: [{ type: 'text', value: content.jumbo }], images: [], attachments }
  }
  if (content.sticker) {
    return { jumbo: null, segments: [], images: [content.sticker], sticker: null, attachments }
  }
  return { ...content, attachments }
}
