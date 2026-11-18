// Gmail helpers for the Fast Connector. Nothing is stored: every call goes to
// Gmail with the signed-in owner's own (encrypted-at-rest, server-held) token via
// googleFetch. Ported from LexDictum's server/utils/gmail.ts, minus its firm/invoice
// coupling and zod.
//
// SAFETY: reading mail is a read; `replyInGmailThread` SENDS mail from the user's
// account. It only ever replies INSIDE an existing thread (the recipient is the
// thread's own counterpart, never a caller-chosen address) — see below.

import type { H3Event } from 'h3'
import { googleFetch } from './googleOAuth'

const GMAIL_API = 'https://gmail.googleapis.com/gmail/v1/users/me'

interface GmailPart {
  mimeType: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { attachmentId?: string; size?: number; data?: string }
  parts?: GmailPart[]
}

export interface GmailMessage {
  id: string
  threadId: string
  labelIds?: string[]
  snippet?: string
  internalDate: string
  payload: GmailPart
}

export interface MailThread {
  id: string
  subject: string
  /** Display name (or address) of the other party. */
  counterpart: string
  counterpartEmail: string
  snippet: string
  /** ISO datetime of the newest message. */
  date: string
  messageCount: number
  unread: boolean
  lastDirection: 'inbound' | 'outbound'
}

export interface MailMessage {
  id: string
  threadId: string
  direction: 'inbound' | 'outbound'
  fromName: string
  fromEmail: string
  to: string[]
  cc: string[]
  subject: string
  text: string
  date: string
  read: boolean
  attachments: { filename: string; contentType: string; size: number }[]
}

/** Gmail message and thread ids are hex strings; refuse anything that could alter the URL path. */
export function gmailId(id: unknown): string {
  if (typeof id !== 'string' || !/^[\da-f]{1,32}$/.test(id)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid Gmail id' })
  }
  return id
}

const MAX_TEXT = 20_000
const header = (part: GmailPart, name: string) => part.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? ''

/** "Ana <ana@x.es>" / "ana@x.es" / '"Pérez, Luis" <luis@x.es>' → name + email. */
export function parseAddress(raw: string): { name: string; email: string } {
  const m = raw.match(/^\s*(?:"?([^"<]*?)"?\s*)?<([^<>\s]+@[^<>\s]+)>\s*$/)
  if (m) return { name: (m[1] ?? '').trim(), email: m[2]!.trim() }
  const bare = raw.trim().match(/^[^\s<>,]+@[^\s<>,]+$/)
  return { name: '', email: bare ? bare[0] : '' }
}

// Commas inside quotes or <> do not split: 'Ana <a@x.es>, "Pérez, Luis" <l@x.es>'.
const addressList = (value: string) =>
  (value.match(/(?:"[^"]*"|<[^>]*>|[^,])+/g) ?? []).map(parseAddress).filter((a) => a.email)

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }

// Gmail's snippets come HTML-escaped ("It&#39;s").
export const unescapeHtml = (text: string) =>
  text.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|lt|gt|quot|apos));/gi, (_, dec?: string, hex?: string, name?: string) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : ENTITIES[name!.toLowerCase()]!)

export const htmlToText = (html: string) =>
  unescapeHtml(html.replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>|<[^>]+>/g, ' ')).replace(/[ \t]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim()

// Body parts keep the sender's charset; most are UTF-8, older clients send Latin-1.
function decode(part: GmailPart): string {
  const bytes = Buffer.from(part.body!.data!, 'base64url')
  const charset = header(part, 'content-type').match(/charset="?([\w-]+)/i)?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return bytes.toString('utf8')
  }
}

function findBody(part: GmailPart, mimeType: string): string | undefined {
  if (part.mimeType === mimeType && part.body?.data && !part.filename) return decode(part)
  for (const child of part.parts ?? []) {
    const found = findBody(child, mimeType)
    if (found !== undefined) return found
  }
}

const attachmentParts = (part: GmailPart): GmailPart[] =>
  [...(part.filename ? [part] : []), ...(part.parts ?? []).flatMap(attachmentParts)]

const isOutbound = (m: GmailMessage) => !!m.labelIds?.includes('SENT')
const withoutDrafts = (ms: GmailMessage[]) => ms.filter((m) => !m.labelIds?.includes('DRAFT'))
const dateOf = (m: GmailMessage) => new Date(Number(m.internalDate)).toISOString()

export function toMailThread(id: string, messages: GmailMessage[]): MailThread {
  const last = messages.at(-1)!
  const outbound = isOutbound(last)
  const other = outbound ? addressList(header(last.payload, 'to'))[0] : parseAddress(header(last.payload, 'from'))
  return {
    id,
    subject: header(messages[0]!.payload, 'subject') || '(no subject)',
    counterpart: other?.name || other?.email || '',
    counterpartEmail: other?.email ?? '',
    snippet: unescapeHtml(last.snippet ?? ''),
    date: dateOf(last),
    messageCount: messages.length,
    unread: messages.some((m) => m.labelIds?.includes('UNREAD')),
    lastDirection: outbound ? 'outbound' : 'inbound'
  }
}

export function toMailMessage(message: GmailMessage): MailMessage {
  const { payload } = message
  const from = parseAddress(header(payload, 'from'))
  const html = findBody(payload, 'text/html')
  const text = findBody(payload, 'text/plain') ?? (html ? htmlToText(html) : unescapeHtml(message.snippet ?? ''))
  return {
    id: message.id,
    threadId: message.threadId,
    direction: isOutbound(message) ? 'outbound' : 'inbound',
    fromName: from.name,
    fromEmail: from.email,
    to: addressList(header(payload, 'to')).map((a) => a.email),
    cc: addressList(header(payload, 'cc')).map((a) => a.email),
    subject: header(payload, 'subject'),
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}\n…[truncated]` : text,
    date: dateOf(message),
    read: !message.labelIds?.includes('UNREAD'),
    attachments: attachmentParts(payload).map((p) => ({ filename: p.filename!, contentType: p.mimeType, size: p.body?.size ?? 0 }))
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++
      out[i] = await fn(items[i]!)
    }
  }))
  return out
}

/** Newest threads of the inbox, or of a Gmail search (`q`) across all mail but spam and trash. */
export async function listMailThreads(
  event: H3Event, userId: string, opts: { q?: string; limit?: number; pageToken?: string } = {}
): Promise<{ threads: MailThread[]; nextPageToken: string | null }> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 20), 1), 50)
  const { threads = [], nextPageToken } = await googleFetch<{ threads?: { id: string }[]; nextPageToken?: string }>(
    event, userId, 'gmail', `${GMAIL_API}/threads`,
    { query: { ...(opts.q ? { q: opts.q } : { labelIds: 'INBOX' }), maxResults: limit, ...(opts.pageToken ? { pageToken: opts.pageToken } : {}) } }
  )
  // One call per thread for its headers; five at a time stays under Gmail's per-user rate limit.
  const full = await mapLimit(threads, 5, (t) => googleFetch<{ messages: GmailMessage[] }>(
    event, userId, 'gmail', `${GMAIL_API}/threads/${t.id}`,
    { query: { format: 'metadata', metadataHeaders: ['From', 'To', 'Subject'] } }
  ))
  return {
    threads: threads.flatMap((t, i) => {
      const messages = withoutDrafts(full[i]!.messages ?? [])
      return messages.length ? [toMailThread(t.id, messages)] : []
    }),
    nextPageToken: nextPageToken ?? null
  }
}

/** Every message of a thread, oldest first. Read-only: opening it doesn't mark it read in Gmail. */
export async function getMailThread(event: H3Event, userId: string, id: string): Promise<MailMessage[]> {
  const { messages = [] } = await googleFetch<{ messages?: GmailMessage[] }>(
    event, userId, 'gmail', `${GMAIL_API}/threads/${gmailId(id)}`, { query: { format: 'full' } }
  )
  return withoutDrafts(messages).map(toMailMessage)
}

const EMAIL_RE = /^[^\s<>,;"]+@[^\s<>,;"]+$/
/** Header values come from a received email or the caller: strip line breaks so they can't inject headers. */
const line = (value: string) => value.replace(/[\r\n]+/g, ' ')

/** Builds the RFC 2822 reply. Pure — unit-tested. */
export function buildReplyRaw(opts: {
  to: string; subject: string; text: string; cc?: string[]; messageId?: string; references?: string
}): string {
  const subject = /^re:/i.test(opts.subject) ? opts.subject : `Re: ${opts.subject}`
  return [
    `To: ${line(opts.to)}`,
    ...(opts.cc?.length ? [`Cc: ${line(opts.cc.join(', '))}`] : []),
    `Subject: =?UTF-8?B?${Buffer.from(subject).toString('base64')}?=`,
    ...(opts.messageId
      ? [`In-Reply-To: ${line(opts.messageId)}`, `References: ${line(`${opts.references ?? ''} ${opts.messageId}`.trim())}`]
      : []),
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    Buffer.from(opts.text).toString('base64')
  ].join('\r\n')
}

/** Replies INSIDE a Gmail thread from the user's own account. The recipient is the
 *  thread's last inbound sender (or its Reply-To) — never a caller-chosen address — so
 *  this cannot be used to mail arbitrary people; only `cc` is caller-supplied (validated). */
export async function replyInMailThread(
  event: H3Event, userId: string, threadId: string, input: { text: string; cc?: string[] }
): Promise<{ to: string }> {
  const text = typeof input.text === 'string' ? input.text.trim() : ''
  if (!text || text.length > 20_000) throw createError({ statusCode: 400, statusMessage: 'Invalid reply text' })
  const cc = input.cc ?? []
  if (cc.length > 10 || cc.some((a) => typeof a !== 'string' || !EMAIL_RE.test(a))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid cc' })
  }
  const id = gmailId(threadId)
  const { messages = [] } = await googleFetch<{ messages?: GmailMessage[] }>(
    event, userId, 'gmail', `${GMAIL_API}/threads/${id}`,
    { query: { format: 'metadata', metadataHeaders: ['From', 'To', 'Reply-To', 'Subject', 'Message-ID', 'References'] } }
  )
  const live = withoutDrafts(messages)
  const last = live.findLast((m) => !isOutbound(m)) ?? live.at(-1)
  if (!last) throw createError({ statusCode: 404, statusMessage: 'Thread not found' })
  const to = parseAddress(header(last.payload, 'reply-to') || header(last.payload, 'from')).email
  if (!to) throw createError({ statusCode: 422, statusMessage: 'This thread has no address to reply to' })
  const raw = buildReplyRaw({
    to, subject: header(last.payload, 'subject'), text, cc,
    messageId: header(last.payload, 'message-id'), references: header(last.payload, 'references')
  })
  try {
    await googleFetch(event, userId, 'gmail', `${GMAIL_API}/messages/send`, {
      method: 'POST', body: { raw: Buffer.from(raw).toString('base64url'), threadId: id }
    })
  } catch (e) {
    if ((e as { statusCode?: number }).statusCode === 403) {
      throw createError({ statusCode: 412, statusMessage: 'Reconnect Gmail to allow sending replies' })
    }
    throw e
  }
  return { to }
}
