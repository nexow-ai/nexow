// What a phone costs, in credits.
//
// Credits are burned at provider COST (the ledger's invariant — see
// ~/codegen/credits and ~/billing/pricing), so a phone charge is simply the
// provider's price converted at the credit's cost peg. Nothing here knows the
// peg's value: it changes with the model rates, and a re-peg on another branch
// must not silently change what a minute of phone costs in dollars.
//
// Two line items:
//   * device time — the Android provider bills per running minute;
//   * number rent — the number provider bills per month, per country/type.
// Both arrive as cents from configuration or the provider's pricing API.

import { CREDIT_COST_CENTS } from './pricing'

/** Credits for a provider charge of `cents`, rounded UP so a charge never burns
 *  fewer credits than it cost. Zero and negative charges are free. */
export function creditsForCents(cents: number): number {
  if (!Number.isFinite(cents) || cents <= 0) return 0
  return Math.ceil(cents / CREDIT_COST_CENTS)
}

/** Credits for `minutes` of device time at `minuteCents` per minute. */
export function deviceMinutesCredits(minutes: number, minuteCents: number): number {
  const m = Math.max(0, Math.floor(minutes))
  return creditsForCents(m * minuteCents)
}

/** Credits for one month of a number at `monthlyCents`. */
export function numberRentCredits(monthlyCents: number): number {
  return creditsForCents(monthlyCents)
}
