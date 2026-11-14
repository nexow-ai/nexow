// A room's last-message preview, as chat_rooms.last_message_preview stores it: the text of a
// text or sticker message, or a bracketed token for everything else — send_chat_message
// writes '[' || kind || ']' ([image], [video], [gif]) and start_room_live writes [live].
// The tokens are data, not copy: this names the i18n key each one is shown as.

const TOKEN_KEYS: Record<string, string> = {
  '[image]': 'community.chat.previews.image',
  '[video]': 'community.chat.previews.video',
  '[gif]': 'community.chat.previews.gif',
  '[live]': 'community.chat.live.preview'
}

/** The i18n key a preview token is shown as, or null when the preview is real text. Pure. */
export function roomPreviewKey(preview: string | null | undefined): string | null {
  if (!preview) return null
  return TOKEN_KEYS[preview.trim()] ?? null
}
