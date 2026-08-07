// Marketing-site contact form.
//
// Unauthenticated by design (pre-account). The shared guard middleware applies
// the per-IP rate limit + body cap (scope: 'community' — same budget as bug
// reports and newsletter signups; see server/utils/requestGuards.ts).
// Persistence is delegated to recordContactMessage — a log today, a DB insert
// (and a notification to the routed inbox) soon.
//
// Public path: POST /api/contact (https://x.nexow.ai/api/contact).

import { handleContactPost } from '../utils/handleContactPost'

export default defineEventHandler(handleContactPost)
