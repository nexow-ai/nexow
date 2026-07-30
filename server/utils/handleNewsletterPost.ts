// Shared handler for POST /api/newsletter.

import { randomUUID } from 'node:crypto'
import type { H3Event } from 'h3'
import { applyNewsletterCors } from './newsletterCors'
import { recordNewsletterSignup } from './newsletter'

interface NewsletterBody {
  email?: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function handleNewsletterPost(event: H3Event) {
  applyNewsletterCors(event)

  const body = await readBody<NewsletterBody>(event)
  const email = (body?.email ?? '').trim().toLowerCase()

  if (!email || email.length > 254 || !EMAIL_RE.test(email)) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid email' })
  }

  const signup = recordNewsletterSignup(
    { email },
    {
      id: randomUUID(),
      receivedAt: Date.now(),
      userAgent: getRequestHeader(event, 'user-agent') ?? null,
      origin: getRequestHeader(event, 'origin') ?? null,
    },
  )

  return { ok: true, id: signup.id }
}
