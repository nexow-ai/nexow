// Persistence seam for marketing-site newsletter signups.
//
// There is no dedicated table yet, so a signup is currently captured to the
// server log (and nothing leaves the host). `recordNewsletterSignup` is the
// single place that owns persistence: when the DB lands, swap the body of this
// function for the insert and every caller keeps working unchanged.

/** Placement the signup came from, so the footer subscribe box and the plans
 *  billing waitlist stay tellable apart in the record. */
export const DEFAULT_NEWSLETTER_SOURCE = 'unknown'

/** A source is a short slug (`footer`, `billing-waitlist`). Callers are public
 *  and unauthenticated, so an unrecognised or malformed tag is normalised
 *  rather than rejected — the email is the part worth keeping, and a bad tag
 *  must never cost us a signup. */
const SOURCE_RE = /^[a-z0-9][a-z0-9-]{0,31}$/

export function normalizeNewsletterSource(raw: unknown): string {
  if (typeof raw !== 'string') return DEFAULT_NEWSLETTER_SOURCE
  const source = raw.trim().toLowerCase()
  return SOURCE_RE.test(source) ? source : DEFAULT_NEWSLETTER_SOURCE
}

export interface NewsletterInput {
  email: string
  source: string
}

export interface NewsletterSignup extends NewsletterInput {
  id: string
  /** Epoch ms the server accepted the signup. */
  receivedAt: number
  /** Coarse provenance for abuse triage; never shown to the user. */
  userAgent: string | null
  /** Marketing-site origin when the request was cross-origin. */
  origin: string | null
}

export interface RecordNewsletterOptions {
  id: string
  receivedAt: number
  userAgent?: string | null
  origin?: string | null
}

export function recordNewsletterSignup(input: NewsletterInput, opts: RecordNewsletterOptions): NewsletterSignup {
  const signup: NewsletterSignup = {
    id: opts.id,
    receivedAt: opts.receivedAt,
    userAgent: opts.userAgent ?? null,
    origin: opts.origin ?? null,
    email: input.email,
    source: input.source,
  }

  // TODO(db): replace this log with the persistent write once the store exists.
  console.info('[newsletter]', JSON.stringify(signup))

  return signup
}
