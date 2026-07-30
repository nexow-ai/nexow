// Persistence seam for marketing-site newsletter signups.
//
// There is no dedicated table yet, so a signup is currently captured to the
// server log (and nothing leaves the host). `recordNewsletterSignup` is the
// single place that owns persistence: when the DB lands, swap the body of this
// function for the insert and every caller keeps working unchanged.

export interface NewsletterInput {
  email: string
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
  }

  // TODO(db): replace this log with the persistent write once the store exists.
  console.info('[newsletter]', JSON.stringify(signup))

  return signup
}
