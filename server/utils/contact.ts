// Persistence seam for marketing-site contact-form messages.
//
// `recordContactMessage` is the single place that owns persistence: it inserts
// the message into `public.contact_messages` (migration 0199) with the service
// role. If that write cannot happen — table not migrated yet (PGRST205), no
// service key, any insert error — the message falls back to the `[contact]` log
// line it has always written, so nothing is lost and the submitter still gets a
// 2xx. The notification mail to `record.inbox` is sent by the route
// (server/utils/contactMail.ts), off the response path.

import { clipHeader, isoTime, persistOrLog, storableRow } from './inboundStore'

export type ContactType = 'support' | 'sales' | 'partnership' | 'other'

/** Inquiry types the form offers; anything else is normalised to 'other'. */
export const CONTACT_TYPES = ['support', 'sales', 'partnership', 'other'] as const

/** Inbox each inquiry type is destined for. admin@nexow.ai is the only inbox
 *  today (support@ and partners@ do not exist); the type is still recorded, and
 *  the routing decision lives here so a dedicated inbox can come back per type
 *  without touching the callers. */
const INBOXES: Record<ContactType, string> = {
  support: 'admin@nexow.ai',
  sales: 'admin@nexow.ai',
  partnership: 'admin@nexow.ai',
  other: 'admin@nexow.ai',
}

export function inboxForContactType(type: ContactType): string {
  return INBOXES[type]
}

export interface ContactInput {
  name: string
  email: string
  type: ContactType
  message: string
}

export interface ContactMessage extends ContactInput {
  id: string
  /** Epoch ms the server accepted the message. */
  receivedAt: number
  /** Inbox the message is destined for, derived from `type`. */
  inbox: string
  /** Coarse provenance for abuse triage; never shown to the user. */
  userAgent: string | null
  /** Marketing-site origin when the request was cross-origin. */
  origin: string | null
}

export interface RecordContactOptions {
  id: string
  receivedAt: number
  userAgent?: string | null
  origin?: string | null
}

/** The `contact_messages` row for a record (column names per migration 0199). */
export function contactRow(record: ContactMessage) {
  return storableRow({
    id: record.id,
    received_at: isoTime(record.receivedAt),
    inbox: record.inbox,
    type: record.type,
    name: record.name,
    email: record.email,
    message: record.message,
    user_agent: clipHeader(record.userAgent),
    origin: clipHeader(record.origin),
  })
}

export async function recordContactMessage(input: ContactInput, opts: RecordContactOptions): Promise<ContactMessage> {
  const record: ContactMessage = {
    id: opts.id,
    receivedAt: opts.receivedAt,
    inbox: inboxForContactType(input.type),
    userAgent: opts.userAgent ?? null,
    origin: opts.origin ?? null,
    name: input.name,
    email: input.email,
    type: input.type,
    message: input.message,
  }

  await persistOrLog('contact', record, (db) => db.from('contact_messages').insert(contactRow(record)))

  return record
}
