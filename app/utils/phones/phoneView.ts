// What the handset shows, from the server's row. Pure: every row shape maps to
// exactly one screen, and that mapping is unit-tested — the old component's
// inline switch rendered a pending start, a slot wait and a provider error all
// as a plain "Power on", which is why a phone could look dead while it worked.
//
// The row is the truth (server/utils/phones/advance.ts); this only reads it.
//   * `power` is the user's intent and may run ahead of `status`: on while still
//     provisioning (boots when ready), on while saving (restart queued), on while
//     ready (start pending / waiting for a slot);
//   * `error` on a NON-error row is a transient problem the step is retrying.

export type PhoneViewKind =
  | 'loading'
  | 'gone'
  | 'provisioning'
  | 'error'
  | 'suspended'
  | 'paused'
  | 'off'
  | 'pending'
  | 'waitingSlot'
  | 'starting'
  | 'online'
  | 'saving'
  | 'deleting'

export interface PhoneViewRow {
  status: string
  power: string
  phase?: string | null
  pause_reason?: string | null
  error?: string | null
}

export interface PhoneView {
  kind: PhoneViewKind
  /** Why a phone is off/paused (idle, session_cap, credits, provider, rent). */
  reason: string | null
  /** The error code to explain, terminal (kind 'error') or transient. */
  error: string | null
  /** The user asked for power while the device was busy; it will follow. */
  queuedOn: boolean
}

/** Error codes the handset explains in words; anything else is shown as
 *  "something went wrong" with the raw text behind a disclosure. */
export const PHONE_KNOWN_ERRORS = [
  'insufficient_credits',
  'regulatory',
  'no_numbers',
  'country_unavailable',
  'numbers_not_configured',
  'image_timeout',
  'image_failed',
  'image_missing',
  'recipe_missing',
  'instance_missing',
  'no_slots',
  'provider_capacity',
  'start_timeout',
  'device_lost',
  'device_lost_before_online',
  'save_failed',
  'save_timeout'
] as const

export function knownPhoneError(code: string | null | undefined): string | null {
  return code && (PHONE_KNOWN_ERRORS as readonly string[]).includes(code) ? code : null
}

export function phoneView(row: PhoneViewRow | null | undefined, opts: { loading: boolean }): PhoneView {
  const base = { reason: null, error: null, queuedOn: false }
  if (!row) return { ...base, kind: opts.loading ? 'loading' : 'gone' }
  const on = row.power === 'on'
  const error = row.error ?? null
  switch (row.status) {
    case 'provisioning':
      return { ...base, kind: 'provisioning', error, queuedOn: on }
    case 'error':
      return { ...base, kind: 'error', error }
    case 'suspended':
      return { ...base, kind: 'suspended', reason: 'rent' }
    case 'starting':
      return { ...base, kind: on ? 'starting' : 'saving' }
    case 'online':
      return { ...base, kind: on ? 'online' : 'saving' }
    case 'stopping':
      return { ...base, kind: 'saving', reason: row.pause_reason ?? null, error, queuedOn: on }
    case 'deleting':
      return { ...base, kind: 'deleting' }
    case 'ready':
    default: {
      if (on) {
        const waiting = error === 'no_slots' || error === 'provider_capacity'
        return { ...base, kind: waiting ? 'waitingSlot' : 'pending', error: waiting && error === 'no_slots' ? null : error }
      }
      const reason = row.pause_reason ?? null
      if (reason === 'credits' || reason === 'provider') return { ...base, kind: 'paused', reason, error }
      return { ...base, kind: 'off', reason, error }
    }
  }
}

/** Kinds during which the server should be nudged every few seconds. */
export function phoneViewTransitional(kind: PhoneViewKind): boolean {
  return kind === 'provisioning' || kind === 'pending' || kind === 'starting' || kind === 'saving' || kind === 'deleting'
}
