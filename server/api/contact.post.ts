// Marketing-site contact form.
//
// Unauthenticated by design (pre-account). The shared guard middleware applies
// the per-IP rate limit + body cap (scope: 'community' — same budget as bug
// reports and newsletter signups; see server/utils/requestGuards.ts).
// Persistence is delegated to recordContactMessage — a row in
// public.contact_messages (0199), or the log line when storage is unavailable —
// and the routed inbox is mailed via Cloudflare Email when the CONTACT_MAIL
// binding exists (server/utils/contactMail.ts).
//
// Public path: POST /api/contact (https://x.nexow.ai/api/contact).

import { handleContactPost } from '../utils/handleContactPost'

export default defineEventHandler(handleContactPost)
