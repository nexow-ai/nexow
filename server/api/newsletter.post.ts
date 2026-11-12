// Marketing-site newsletter signup.
//
// Unauthenticated by design (pre-account). The shared guard middleware applies
// the per-IP rate limit + body cap (scope: 'community' — same budget as bug
// reports; see server/utils/requestGuards.ts). Persistence is delegated to
// recordNewsletterSignup — a row in public.newsletter_signups (0199, one per
// address), or the log line when storage is unavailable.
//
// Public path: POST /api/newsletter (https://x.nexow.ai/api/newsletter).
// GET /newseller stays the public @newseller profile page.

import { handleNewsletterPost } from '../utils/handleNewsletterPost'

export default defineEventHandler(handleNewsletterPost)
