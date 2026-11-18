// Pure: a Baileys message → the row Nexow stores. No I/O, unit-tested from the repo's
// root suite (test/whatsapp/parse.test.ts). Ported from LexDictum's parseWebMessage,
// minus media downloads (v1 stores a label + caption, not the file).

import { getContentType, isJidBroadcast, isJidGroup, isJidNewsletter, isLidUser, isPnUser, jidDecode, normalizeMessageContent } from 'baileys'
import type { WAMessage } from 'baileys'

export interface ParsedMessage {
  /** Phone number (people) or group id, no '+' — the chat key. */
  waId: string
  /** The address to send to / resolve LIDs against. */
  chatJid: string
  isGroup: boolean
  wamid: string
  fromMe: boolean
  /** Group sender's number (empty in direct chats and for own messages). */
  author: string
  authorName: string
  /** The chat's display name when the message carries one (direct chats only). */
  chatName: string
  type: string
  body: string
  /** ISO datetime. */
  sentAt: string
}

const LABELS: Record<string, string> = {
  imageMessage: '[Image]', audioMessage: '[Audio]', videoMessage: '[Video]', ptvMessage: '[Video]',
  documentMessage: '[Document]', documentWithCaptionMessage: '[Document]', stickerMessage: '[Sticker]'
}

export const MAX_BODY = 4000

/** A WhatsApp message as a stored row: people and groups, every kind of content;
 *  null for statuses, channels, reactions, edits and protocol noise. */
export function parseMessage(m: WAMessage): ParsedMessage | null {
  const key = m.key
  const remote = key.remoteJid ?? ''
  if (!key.id || !remote || isJidBroadcast(remote) || isJidNewsletter(remote)) return null
  const isGroup = !!isJidGroup(remote)
  // People: prefer the phone-number address; LID-only chats are resolved by the caller.
  const chatJid = isGroup || isPnUser(remote) ? remote : isPnUser(key.remoteJidAlt) ? key.remoteJidAlt! : remote
  if (!isGroup && !isPnUser(chatJid) && !isLidUser(chatJid)) return null

  const content = normalizeMessageContent(m.message)
  const type = getContentType(content ?? undefined)
  if (!content || !type) return null

  let body: string | null | undefined
  if (type === 'conversation') body = content.conversation
  else if (type === 'extendedTextMessage') body = content.extendedTextMessage?.text
  else if (type === 'buttonsResponseMessage') body = content.buttonsResponseMessage?.selectedDisplayText
  else if (type === 'listResponseMessage') body = content.listResponseMessage?.title
  else if (type === 'locationMessage' || type === 'liveLocationMessage') {
    const l = content[type]!
    const place = 'name' in l ? [l.name, l.address].filter(Boolean).join(', ') : ''
    body = `📍 ${place ? `${place} ` : ''}https://maps.google.com/?q=${l.degreesLatitude},${l.degreesLongitude}`
  } else if (type === 'contactMessage' || type === 'contactsArrayMessage') {
    const cards = type === 'contactMessage' ? [content.contactMessage!] : content.contactsArrayMessage!.contacts ?? []
    body = cards.map((c) => {
      const waid = (c.vcard ?? '').match(/waid=(\d+)/)?.[1]
      return `👤 ${c.displayName ?? ''} ${waid ? `+${waid}` : ''}`.trim()
    }).join('\n')
  } else if (type === 'pollCreationMessage' || type === 'pollCreationMessageV3') {
    const poll = content[type]!
    body = `📊 ${poll.name}\n${(poll.options ?? []).map((o) => `• ${o.optionName}`).join('\n')}`
  } else if (LABELS[type]) {
    const file = (type === 'documentWithCaptionMessage'
      ? content.documentWithCaptionMessage?.message?.documentMessage
      : content[type as 'imageMessage']) as { caption?: string | null; fileName?: string | null } | undefined
    body = [LABELS[type], file?.caption ?? file?.fileName].filter(Boolean).join(' ')
  }
  // Reactions, edits, deletions and protocol messages have no body: skipped.
  if (!body) return null

  const authorJid = isGroup && !key.fromMe ? (isPnUser(key.participantAlt) ? key.participantAlt : key.participant ?? undefined) : undefined
  return {
    waId: jidDecode(chatJid)!.user,
    chatJid,
    isGroup,
    wamid: key.id,
    fromMe: !!key.fromMe,
    author: authorJid ? jidDecode(authorJid)?.user ?? '' : '',
    authorName: isGroup && !key.fromMe ? m.pushName ?? '' : '',
    // In groups pushName is the author's, not the chat's.
    chatName: isGroup || key.fromMe ? '' : m.pushName ?? '',
    type: type.replace(/Message(V\d)?$/, '').replace('conversation', 'text').replace('extendedText', 'text').replace('documentWithCaption', 'document'),
    body: body.length > MAX_BODY ? body.slice(0, MAX_BODY) : body,
    sentAt: new Date(Number(m.messageTimestamp ?? Date.now() / 1000) * 1000).toISOString()
  }
}
