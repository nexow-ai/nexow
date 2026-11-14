// Which kind of phone a row is. A phone is always a cloud Android device; a real
// number is optional (the create form's "Android device only" choice, 0182). The
// marker is the absence of a country — a numberless row has none, and the
// database refuses a number on a row without one — so there is no second flag
// that could disagree with it.
//
// Pure + DOM-free: the step function, the routes and the components all read it.

export function phoneHasNumber(row: { country_code?: string | null } | null | undefined): boolean {
  return !!row?.country_code
}

/**
 * The columns a browser may see of a phone row — everything the UI renders, none
 * of the provider ids, the lease or the counters. The client's realtime select and
 * every /api/phones response use this one list, so the two can never disagree.
 * `last_saved_at` arrived with migration 0215: OPTIONAL — a select that names it
 * on a database without it falls back to the base list (see usePhones).
 */
export const PHONE_CLIENT_FIELDS = [
  'id',
  'status',
  'phase',
  'power',
  'label',
  'country_code',
  'number_type',
  'phone_number',
  'instance_state',
  'online_since',
  'last_seen_at',
  'billed_until',
  'rent_paid_until',
  'rent_grace_until',
  'pause_reason',
  'error',
  'created_at',
  'updated_at'
] as const

export const PHONE_OPTIONAL_FIELDS = ['last_saved_at'] as const

/** A server row reduced to what its owner's browser may see. */
export function clientPhone<T extends Record<string, unknown>>(row: T | null | undefined): Record<string, unknown> | null {
  if (!row) return null
  const out: Record<string, unknown> = {}
  for (const key of [...PHONE_CLIENT_FIELDS, ...PHONE_OPTIONAL_FIELDS]) if (key in row) out[key] = row[key]
  return out
}
