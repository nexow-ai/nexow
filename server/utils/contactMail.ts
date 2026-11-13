// Mail each contact-form message to the inbox it was routed to, through
// Cloudflare Email Sending (the Workers `send_email` binding).
//
// The binding is declared in wrangler.jsonc at the top level AND in each env block
// (bindings do not inherit). This reads it off the request-scoped Workers env and
// quietly does nothing when it is absent — in `nuxt dev`, in tests, on a Worker
// deployed without it.
//
// Sender domain: nexow.studio, which is already onboarded for Email Sending on this
// account (DKIM + SPF on cf-bounce.nexow.studio, DMARC p=reject). nexow.ai is NOT
// onboarded on purpose: its mail runs on Google Workspace with its own SPF and a
// _dmarc record, and onboarding writes a second _dmarc TXT — two DMARC records make
// DMARC fail for every Google message from the domain. This mail only goes to our
// own inbox with reply-to set to the submitter, so the sender domain is invisible
// to them. Moving to contact@nexow.ai needs a DMARC merge done by hand first.
//
// Fire-and-forget: the send rides event.waitUntil, so the submitter's response never
// waits on it, and a failure is logged (error code only) and never surfaced. The
// message is already stored (or logged) by recordContactMessage before this runs.
//
// Plain text only. Everything submitter-controlled that lands in a header (the
// subject carries the name; reply-to is the address) is stripped of CR/LF and other
// control characters and length-capped, so a field cannot smuggle a header in.

import type { H3Event } from 'h3'
import type { ContactMessage } from './contact'

/** Name of the `send_email` binding this module looks for. */
export const CONTACT_MAIL_BINDING = 'CONTACT_MAIL'

/** Sender: an address on nexow.studio, the domain onboarded for Email Sending
 *  (see the header for why not nexow.ai). Must match `allowed_sender_addresses`. */
export const CONTACT_MAIL_FROM = { email: 'contact@nexow.studio', name: 'Nexow contact form' } as const

const SUBJECT_NAME_MAX = 80
const SUBJECT_MAX = 160
const BODY_FIELD_MAX = 512
const MESSAGE_MAX = 4_000
const ADDRESS_MAX = 254

/** The structured message the binding's `send()` takes (the subset used here). */
export interface ContactMail {
  to: string
  from: { email: string; name: string }
  replyTo?: string
  subject: string
  text: string
  headers: Record<string, string>
}

interface SendEmailBinding {
  send(message: ContactMail): Promise<unknown>
}

/** One line, safe for a header: every control character (CR, LF, TAB, NUL, DEL,
 *  C1, and the Unicode line/paragraph separators) becomes a space, runs of
 *  whitespace collapse, and the result is trimmed and capped. */
export function headerSafe(value: string, max: number): string {
  const flat = value.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  if (flat.length <= max) return flat
  return `${flat.slice(0, max - 1).replace(/[\ud800-\udbff]$/, '')}…`
}

/** Multi-line plain text: newlines normalised to LF, every other control
 *  character dropped (tab kept), capped. */
export function bodySafe(value: string, max: number): string {
  const clean = value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '')
  if (clean.length <= max) return clean
  return `${clean.slice(0, max).replace(/[\ud800-\udbff]$/, '')}…`
}

/** A bare address fit for a header, or null. The route already validated the
 *  shape; this is the belt to that brace — anything with whitespace/control
 *  characters, angle brackets, double quotes, list separators or more than one @
 *  is refused (an apostrophe is a legal local-part character and stays). */
export function headerAddress(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const v = value.trim()
  if (!v || v.length > ADDRESS_MAX) return null
  if (/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029<>",;:()[\]\\]/.test(v)) return null
  return /^[^@]+@[^@]+\.[^@]+$/.test(v) ? v : null
}

/** Build the notification for one stored contact message. Pure — no I/O. Returns
 *  null when the destination inbox is not a usable address. */
export function buildContactMail(record: ContactMessage): ContactMail | null {
  const to = headerAddress(record.inbox)
  if (!to) return null
  const replyTo = headerAddress(record.email)
  const name = headerSafe(record.name, SUBJECT_NAME_MAX) || 'someone'
  const type = headerSafe(record.type, 32)

  const lines = [
    `New ${type} message from the contact form.`,
    '',
    `Name:      ${headerSafe(record.name, BODY_FIELD_MAX)}`,
    `Email:     ${headerSafe(record.email, ADDRESS_MAX)}`,
    `Type:      ${type}`,
    `Received:  ${new Date(record.receivedAt).toISOString()}`,
    `Reference: ${headerSafe(record.id, 64)}`,
    `Origin:    ${record.origin ? headerSafe(record.origin, BODY_FIELD_MAX) : '-'}`,
    `Browser:   ${record.userAgent ? headerSafe(record.userAgent, BODY_FIELD_MAX) : '-'}`,
    '',
    '---- message ----',
    bodySafe(record.message, MESSAGE_MAX),
    '---- end ----',
    '',
    replyTo
      ? 'Reply to this email to answer the sender directly.'
      : 'The sender address could not be used as Reply-To; copy it from above.',
  ]

  return {
    to,
    from: { ...CONTACT_MAIL_FROM },
    ...(replyTo ? { replyTo } : {}),
    subject: headerSafe(`[Contact: ${type}] ${name}`, SUBJECT_MAX),
    text: lines.join('\n'),
    // A machine-sent notice: tells the inbox's auto-responder (vacation reply) not to
    // answer it — that reply would go to the submitter-chosen Reply-To address.
    headers: { 'Auto-Submitted': 'auto-generated' },
  }
}

function contactMailBinding(event: H3Event): SendEmailBinding | null {
  const env = (event.context as { cloudflare?: { env?: Record<string, unknown> } } | undefined)?.cloudflare?.env
  const binding = env?.[CONTACT_MAIL_BINDING] as { send?: unknown } | undefined
  return binding && typeof binding.send === 'function' ? (binding as SendEmailBinding) : null
}

let reportedUnconfigured = false

/** Queue the notification mail for a contact message. Never throws, never
 *  delays the response: the send is handed to event.waitUntil. No binding → no-op. */
export function sendContactMail(event: H3Event, record: ContactMessage): void {
  const binding = contactMailBinding(event)
  if (!binding) {
    if (!reportedUnconfigured) {
      reportedUnconfigured = true
      console.debug(`[contact-mail] no ${CONTACT_MAIL_BINDING} send_email binding; contact mail is off`)
    }
    return
  }
  const mail = buildContactMail(record)
  if (!mail) {
    console.warn('[contact-mail] not sent', { id: record.id, code: 'bad-inbox' })
    return
  }
  // Promise.resolve().then(...) so a synchronous throw from send() is caught too.
  const task = Promise.resolve()
    .then(() => binding.send(mail))
    .then(
      () => undefined,
      (err: unknown) => {
        const e = err as { code?: unknown; name?: unknown } | null
        console.warn('[contact-mail] not sent', {
          id: record.id,
          code: typeof e?.code === 'string' ? e.code : typeof e?.name === 'string' ? e.name : 'error',
        })
      },
    )
  if (typeof event.waitUntil === 'function') event.waitUntil(task)
}
