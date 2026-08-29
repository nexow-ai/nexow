// Shared pick payload for AccountMessagesEmojiPicker. Every composer — Rooms,
// DMs, comments, posts — receives the same (value, kind, meta) so a GIF or a
// real sticker cannot be handled in one surface and dropped in another.

export type EmojiPickKind = 'emoji' | 'sticker' | 'gif'

export interface EmojiPickMeta {
  width?: number
  height?: number
}

/** Stickers that are emoji-art stay a "send now" message; GIFs and image
 *  stickers are media. Emoji always land in the draft. */
export function isImmediateSendPick(kind: EmojiPickKind): boolean {
  return kind === 'sticker' || kind === 'gif'
}

export function appendEmojiPick(draft: string, value: string, kind: EmojiPickKind): string {
  if (kind === 'emoji' || (kind === 'sticker' && !/^https?:\/\//.test(value))) {
    return draft + value
  }
  const glue = draft && !/\s$/.test(draft) ? ' ' : ''
  return `${draft}${glue}${value}`
}
