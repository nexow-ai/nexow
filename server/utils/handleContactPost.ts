// Shared handler for POST /api/contact.

import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'
import { applyMarketingCors } from './marketingCors'
import { validateContactBody } from './requestGuards'
import { CONTACT_TYPES, recordContactMessage, type ContactType } from './contact'
import { sendContactMail } from './contactMail'

interface ContactBody {
  name?: string
  email?: string
  type?: string
  message?: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** Shortest message we accept — matches the marketing form's own check, so a
 *  one-character "hi" is rejected on both sides rather than only in the UI. */
const MIN_MESSAGE_LENGTH = 8

export async function handleContactPost(event: H3Event) {
  applyMarketingCors(event)

  const body = await readBody<ContactBody>(event)

  // Per-field caps first: the middleware's byte cap bounds what gets buffered,
  // this bounds what a single field can carry inside it.
  const violation = validateContactBody(body)
  if (violation) {
    throw createError({ statusCode: violation.statusCode, statusMessage: violation.message })
  }

  const name = (body?.name ?? '').trim()
  const email = (body?.email ?? '').trim().toLowerCase()
  const message = (body?.message ?? '').trim()
  const rawType = (body?.type ?? '').trim().toLowerCase()
  const type: ContactType = (CONTACT_TYPES as readonly string[]).includes(rawType)
    ? (rawType as ContactType)
    : 'other'

  if (!name) throw createError({ statusCode: 400, statusMessage: 'Missing name' })
  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid email' })
  }
  if (message.length < MIN_MESSAGE_LENGTH) {
    throw createError({ statusCode: 400, statusMessage: 'Message is too short' })
  }

  // Stored (or, if storage is unavailable, logged) before we answer; never throws.
  const record = await recordContactMessage(
    { name, email, type, message },
    {
      id: randomUUID(),
      receivedAt: Date.now(),
      userAgent: getRequestHeader(event, 'user-agent') ?? null,
      origin: getRequestHeader(event, 'origin') ?? null,
    },
  )

  // Notify the routed inbox off the response path (waitUntil); a no-op when the
  // Email binding is not provisioned, and a failure is only logged.
  sendContactMail(event, record)

  return { ok: true, id: record.id }
}
