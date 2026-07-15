// The operator's credit profit margin (%), resolved from public runtime config so the
// Plans / Buy-credits UI derives the SAME credit grants the server grants (both read
// NUXT_PUBLIC_CREDIT_MARGIN_PCT via resolveMarginPct). Returns a plain number — pass it
// to planCredits() / packCredits() / creditsForUsd() from app/billing/pricing.ts.

import { resolveMarginPct } from '~/billing/pricing'

export function useCreditMargin(): number {
  const config = useRuntimeConfig()
  return resolveMarginPct((config.public as { creditMarginPct?: unknown }).creditMarginPct)
}
