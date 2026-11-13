// Shared handler for POST /api/newsletter.

import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'
import { applyMarketingCors } from './marketingCors'
import { normalizeNewsletterSource, recordNewsletterSignup } from './newsletter'

interface NewsletterBody {
  email?: string
  /** Placement tag, e.g. 'footer' / 'billing-waitlist'. Optional and normalised. */
  source?: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function handleNewsletterPost(event: H3Event) {
  applyMarketingCors(event)

  const body = await readBody<NewsletterBody>(event)
  const email = (body?.email ?? '').trim().toLowerCase()

  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid email' })
  }

  const signup = await recordNewsletterSignup(
    { email, source: normalizeNewsletterSource(body?.source) },
    {
      id: randomUUID(),
      receivedAt: Date.now(),
      userAgent: getRequestHeader(event, 'user-agent') ?? null,
      origin: getRequestHeader(event, 'origin') ?? null,
    },
  )

  return { ok: true, id: signup.id }
}
