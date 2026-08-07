// Row access + the entitlement rule for Settings → Security.
//
// Three things live here so no handler has to re-derive them:
//
//   1. `readSecurityTier` — the account's PAID tier, read from the same
//      credit_accounts row the Stripe webhook maintains and resolved through the
//      same `appearanceTier` the client uses. The client gates pixels on its own
//      entitlement ref; this is what gates the actual guards, because a client-side
//      gate on a security control is a suggestion.
//
//   2. `effectivePolicy` — the policy AS ENFORCED. A stored policy is a record of
//      what someone asked for; what runs is that policy intersected with the tier
//      they have TODAY. This matters most in the direction nobody tests: when a
//      Sponsor subscription lapses, the trusted-country guard must stop refusing
//      connections. A paid feature that keeps locking you out after you stop paying
//      is not a feature, it's a hostage situation.
//
//   3. `recordSecurityEvent` — the one writer for the activity log, which no-ops
//      unless the account is entitled AND has alerts on. Nothing is stored for an
//      account that can't see it.
//
// Every function takes the service-role client explicitly (the deviceRows.ts
// pattern) so the handlers stay honest about which privilege they're using.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { meetsTier, type AppearanceTier } from '~/billing/entitlements'
import { clampLabel } from '~/devices/deviceContract'
import { readAccountTier } from './accountTier'
import {
  DEFAULT_SECURITY_POLICY,
  EVENT_SEVERITY,
  EVENT_SUBJECT_CAP,
  SECURITY_EVENT_PAGE,
  isSecurityEventKind,
  normalizeCountryList,
  type SecurityEventKind,
  type SecurityEventRecord,
  type SecurityPolicy,
  type SecuritySeverity
} from '~/utils/security/securityContract'

/** The service-role client every function here takes. Deliberately NOT exported:
 *  Nitro auto-imports every name in server/utils, and deviceRows.ts already owns
 *  this one — two exports of the same name make the registry pick a winner and
 *  warn about it on every build. */
type ServiceClient = SupabaseClient<Database>

type EventRow = Database['public']['Tables']['user_security_events']['Row']
type PolicyRow = Database['public']['Tables']['user_security_policy']['Row']

/** Which tier each paid security control needs. The single table the server reads
 *  — the client's ~/themes/tiers covers appearance only. */
export const SECURITY_FEATURE_TIER = {
  /** The activity log + live alerts. */
  alerts: 'supporter',
  /** The trusted-country location guard. */
  locationGuard: 'sponsor',
  /** Step-up: the vault refuses a session that hasn't cleared the second factor. */
  vaultMfa: 'sponsor'
} as const satisfies Record<string, AppearanceTier>

export type SecurityFeature = keyof typeof SECURITY_FEATURE_TIER

/** The account's tier. Falls back to 'free' on any read failure — a billing blip
 *  must never silently grant a paid guard, and must never keep enforcing one we
 *  can no longer confirm was paid for.
 *
 *  Kept as a named door onto the generic reader so the security handlers read as
 *  security code; the query itself lives in accountTier.ts because web embeds
 *  need the same answer. */
export async function readSecurityTier(supabase: ServiceClient, userId: string): Promise<AppearanceTier> {
  return await readAccountTier(supabase, userId)
}

export function entitledTo(tier: AppearanceTier, feature: SecurityFeature): boolean {
  return meetsTier(tier, SECURITY_FEATURE_TIER[feature])
}

function toPolicy(row: PolicyRow | null): SecurityPolicy {
  if (!row) return { ...DEFAULT_SECURITY_POLICY, allowedCountries: [] }
  return {
    alertsEnabled: !!row.alerts_enabled,
    allowedCountries: normalizeCountryList(row.allowed_countries),
    requireMfaForVault: !!row.require_mfa_for_vault
  }
}

/** The stored policy, defaults when the account has never saved one. Throws on a
 *  read failure: a request path that can't read the policy must not proceed as if
 *  the account had none (that would silently disable the guard). */
export async function readSecurityPolicy(supabase: ServiceClient, userId: string): Promise<SecurityPolicy> {
  const { data, error } = await supabase
    .from('user_security_policy')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read your security policy' })
  return toPolicy(data)
}

/**
 * The policy as it is actually enforced for `tier`: every paid field falls back to
 * its default when the tier no longer reaches it. Pure, so the lapse behaviour is
 * unit-testable without a database.
 */
export function effectivePolicy(policy: SecurityPolicy, tier: AppearanceTier): SecurityPolicy {
  return {
    alertsEnabled: policy.alertsEnabled && entitledTo(tier, 'alerts'),
    allowedCountries: entitledTo(tier, 'locationGuard') ? policy.allowedCountries : [],
    requireMfaForVault: policy.requireMfaForVault && entitledTo(tier, 'vaultMfa')
  }
}

/** Read the policy AND the tier, returning both the stored and the enforced view.
 *  The panel shows the stored one (so a lapsed Sponsor still sees the list they
 *  configured) and says which parts are dormant. */
export async function readPolicyState(
  supabase: ServiceClient,
  userId: string
): Promise<{ tier: AppearanceTier; stored: SecurityPolicy; effective: SecurityPolicy }> {
  const [tier, stored] = await Promise.all([
    readSecurityTier(supabase, userId),
    readSecurityPolicy(supabase, userId)
  ])
  return { tier, stored, effective: effectivePolicy(stored, tier) }
}

export async function writeSecurityPolicy(
  supabase: ServiceClient,
  userId: string,
  policy: SecurityPolicy
): Promise<void> {
  const { error } = await supabase.from('user_security_policy').upsert(
    {
      user_id: userId,
      alerts_enabled: policy.alertsEnabled,
      allowed_countries: policy.allowedCountries,
      require_mfa_for_vault: policy.requireMfaForVault,
      updated_at: new Date().toISOString()
    },
    { onConflict: 'user_id' }
  )
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not save your security policy' })
}

// ---- the activity log -------------------------------------------------------

export interface SecurityEventInput {
  kind: SecurityEventKind
  /** Raise the default severity (never lower it — see EVENT_SEVERITY). */
  severity?: SecuritySeverity
  ip?: string | null
  city?: string | null
  country?: string | null
  countryCode?: string | null
  subject?: string | null
  deviceId?: string | null
}

const SEVERITY_RANK: Record<SecuritySeverity, number> = { info: 0, warning: 1, critical: 2 }

/** Same clamp the device ledger applies to self-reported labels — trimmed, capped,
 *  control characters stripped so a user-agent string can't smuggle line breaks
 *  into a panel that renders one row per event. */
function clampSubject(value: string | null | undefined): string | null {
  return clampLabel(value, EVENT_SUBJECT_CAP)
}

/**
 * Append one event to the account's log — if, and only if, the account is entitled
 * to alerts and has them switched on.
 *
 * Best-effort by design: every caller is in the middle of doing something that
 * matters more (registering a device, removing a factor), and losing one log row
 * must never fail that. Failures are warned, not thrown.
 *
 * Pass `policy` when the caller has already read it (the heartbeat has); otherwise
 * it is read here.
 */
export async function recordSecurityEvent(
  supabase: ServiceClient,
  userId: string,
  input: SecurityEventInput,
  known?: { tier?: AppearanceTier; policy?: SecurityPolicy }
): Promise<boolean> {
  try {
    if (!isSecurityEventKind(input.kind)) return false
    const tier = known?.tier ?? (await readSecurityTier(supabase, userId))
    if (!entitledTo(tier, 'alerts')) return false
    const policy = known?.policy ?? (await readSecurityPolicy(supabase, userId))
    if (!policy.alertsEnabled) return false

    const base = EVENT_SEVERITY[input.kind]
    const asked = input.severity
    const severity: SecuritySeverity =
      asked && SEVERITY_RANK[asked] > SEVERITY_RANK[base] ? asked : base

    const { error } = await supabase.from('user_security_events').insert({
      user_id: userId,
      kind: input.kind,
      severity,
      ip: input.ip ?? null,
      city: input.city ?? null,
      country: input.country ?? null,
      country_code: input.countryCode ?? null,
      subject: clampSubject(input.subject),
      device_id: input.deviceId ?? null
    })
    if (error) {
      console.warn('[security] could not record event:', error.message)
      return false
    }
    return true
  } catch (err) {
    console.warn('[security] could not record event', err)
    return false
  }
}

export function toEventRecord(row: EventRow): SecurityEventRecord {
  return {
    id: row.id,
    occurredAt: row.occurred_at,
    kind: isSecurityEventKind(row.kind) ? row.kind : 'policy_changed',
    severity: (['info', 'warning', 'critical'] as const).includes(row.severity as SecuritySeverity)
      ? (row.severity as SecuritySeverity)
      : 'info',
    ip: row.ip,
    city: row.city,
    country: row.country,
    countryCode: row.country_code,
    subject: row.subject,
    deviceId: row.device_id
  }
}

/** The account's log, newest first. Empty (not an error) when the account has
 *  never had alerts on. */
export async function readSecurityEvents(
  supabase: ServiceClient,
  userId: string
): Promise<SecurityEventRecord[]> {
  const { data, error } = await supabase
    .from('user_security_events')
    .select('*')
    .eq('user_id', userId)
    .order('occurred_at', { ascending: false })
    .limit(SECURITY_EVENT_PAGE)
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read your security activity' })
  return (data ?? []).map(toEventRecord)
}
