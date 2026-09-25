// Shared pick payload for AccountMessagesEmojiPicker. Every composer — Rooms,
// DMs, comments, posts — receives the same (value, kind, meta) so a GIF or a
// real sticker cannot be handled in one surface and dropped in another.

/** 'logo' is a connection logo picked to be WORN as an icon (a screen tab, a
 *  workspace square) — its value is a `logo:` token, not text and not a URL, so
 *  it never reaches a composer: those receive the same pick as a 'gif' picture. */
export type EmojiPickKind = 'emoji' | 'sticker' | 'gif' | 'logo'

export interface EmojiPickMeta {
  width?: number
  height?: number
  /** An animated sticker rather than a GIF: the direct-message threads send it
   *  marked (chatRows `stickerBody`) so it is painted without a bubble. */
  sticker?: boolean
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
