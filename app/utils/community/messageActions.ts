// What the viewer may do to one private message, shared by the 1:1 and the
// group thread (and mirrored by nexow-mobile's message_actions.dart).
//
// The windows are the server's (0155 `private.dm_edit_window` /
// `private.dm_unsend_window`): these only decide which menu items to show,
// the RPCs refuse anything outside them whatever a client offers.

import { groupEventMarkOf } from '~/utils/community/groupEvents'

/** The author edits a message's text for this long after sending it. */
export const EDIT_WINDOW_MS = 15 * 60_000

/** The author takes a message back for everyone for this long. */
export const UNSEND_WINDOW_MS = 48 * 60 * 60_000

export interface ActionableMessage {
  senderId: string
  createdAt: string
  body: string
  deletedAt?: string | null
}

export interface MessageActions {
  copy: boolean
  edit: boolean
  deleteForMe: boolean
  deleteForEveryone: boolean
}

export function messageActions(
  message: ActionableMessage,
  viewerId: string | null,
  now: number = Date.now()
): MessageActions {
  const deleted = !!message.deletedAt
  const mine = !!viewerId && message.senderId === viewerId
  const age = now - Date.parse(message.createdAt)
  // A sticker is a picture, not text to copy or correct.
  const hasText = message.body.trim().length > 0 && !isStickerOnly(message.body)
  // A calendar line is the date's card: it changes from the calendar (0184).
  const isEvent = groupEventMarkOf(message.body) !== null
  return {
    copy: !deleted && hasText && !isEvent,
    edit: mine && !deleted && age <= EDIT_WINDOW_MS && hasText && !isEvent,
    deleteForMe: true,
    deleteForEveryone: mine && !deleted && age <= UNSEND_WINDOW_MS
  }
}

function isStickerOnly(body: string): boolean {
  return /^\S+#sticker$/.test(body.trim())
}
