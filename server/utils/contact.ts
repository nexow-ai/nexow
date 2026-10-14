// Persistence seam for marketing-site contact-form messages.
//
// There is no dedicated table yet, so a message is currently captured to the
// server log (and nothing leaves the host). `recordContactMessage` is the
// single place that owns persistence: when the DB — or an outbound email to the
// routed inbox — lands, swap the body of this function and every caller keeps
// working unchanged.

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

export function recordContactMessage(input: ContactInput, opts: RecordContactOptions): ContactMessage {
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

  // TODO(db): replace this log with the persistent write — and the notification
  // to `record.inbox` — once the store / mailer exists.
  console.info('[contact]', JSON.stringify(record))

  return record
}
