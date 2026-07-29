// The state behind Settings → Security: the account's policy, its activity log,
// its recovery-code bookkeeping, and the posture summary computed from all of it.
//
// Singleton module refs (the useDevices / useAuth idiom) because two surfaces read
// it — the Security tab, and app/plugins/securityAlerts.client.ts, which raises a
// toast the moment a new event lands. Two copies would mean the panel and the alert
// disagreeing about what just happened.
//
// Live by the same route as the device ledger: a postgres_changes subscription on
// user_security_events (the alert channel) and user_security_policy (so a toggle
// flipped on your laptop is already flipped when you look at your phone).
//
// One rule worth stating: the server's `tier` is authoritative here, not the
// client's entitlement ref. The client ref decides whether a control looks
// available; the server decides whether the guard runs. When they disagree — a
// subscription that lapsed a minute ago — the panel should say what is ACTUALLY
// being enforced.

import { computed, ref } from 'vue'
import type { RealtimeChannel } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import {
  DEFAULT_SECURITY_POLICY,
  isSecurityEventKind,
  type PolicyUpdateRequest,
  type SecurityEventRecord,
  type SecurityOverviewResponse,
  type SecurityPolicy,
  type SecuritySeverity
} from '~/utils/security/securityContract'
import { assessPosture, type Posture } from '~/utils/security/securityPosture'
import { storageModeRef } from '~/sync/mode'
import type { AppearanceTier } from '~/billing/entitlements'

type EventRow = Database['public']['Tables']['user_security_events']['Row']
type PolicyRow = Database['public']['Tables']['user_security_policy']['Row']

const policy = ref<SecurityPolicy>({ ...DEFAULT_SECURITY_POLICY })
const events = ref<SecurityEventRecord[]>([])
const recovery = ref<{ remaining: number; total: number; createdAt: string | null }>({
  remaining: 0,
  total: 0,
  createdAt: null
})
const serverTier = ref<AppearanceTier>('free')
const loading = ref(false)
const loaded = ref(false)
const error = ref<string | null>(null)

let channel: RealtimeChannel | null = null
let liveUid: string | null = null
let channelSeq = 0
let inflight: Promise<void> | null = null

/** Fired for every event that arrives live (not for the initial page of history),
 *  so the alert plugin can toast without re-deriving "is this new?". */
type EventListener = (record: SecurityEventRecord) => void
const listeners = new Set<EventListener>()

function rowToEvent(row: EventRow): SecurityEventRecord {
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

function rowToPolicy(row: PolicyRow): SecurityPolicy {
  return {
    alertsEnabled: !!row.alerts_enabled,
    allowedCountries: Array.isArray(row.allowed_countries) ? [...row.allowed_countries] : [],
    requireMfaForVault: !!row.require_mfa_for_vault
  }
}

export function useSecurityCenter() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const appLock = useAppLock()
  const mfa = useMfa()
  const mode = storageModeRef()

  const locationGuardArmed = computed(() => policy.value.allowedCountries.length > 0)

  /** The summary card's model. Recomputes from live state, so turning a control on
   *  moves the ring immediately rather than after a refetch. */
  const posture = computed<Posture>(() =>
    assessPosture({
      mfaEnrolled: mfa.enrolled.value,
      recoveryCodes: recovery.value.remaining,
      appLockEnabled: appLock.enabled.value,
      privateStorage: mode.value === 'local',
      alertsEnabled: policy.value.alertsEnabled,
      locationGuardArmed: locationGuardArmed.value,
      vaultStepUp: policy.value.requireMfaForVault
    })
  )

  /**
   * Fetch the overview. Coalesced (the useCredits idiom), because two callers race
   * at boot by design: the alerts plugin loads it the moment a session appears, and
   * the panel loads it on mount — which is the same instant for anyone whose
   * Settings tab was left open on Security.
   */
  async function load(): Promise<void> {
    if (!import.meta.client) return
    const uid = auth.userId.value
    if (!uid) return
    if (inflight) return inflight
    loading.value = true
    error.value = null
    inflight = (async () => {
      try {
        const data = await $fetch<SecurityOverviewResponse>('/api/security/overview')
        // A sign-out or account switch landed while this was in the air. Adopting
        // it now would paint the PREVIOUS account's policy over a reset panel.
        if (auth.userId.value !== uid) return
        policy.value = data.policy
        events.value = data.events
        recovery.value = data.recovery
        serverTier.value = data.tier
        loaded.value = true
      } catch (e) {
        if (auth.userId.value === uid) error.value = errorText(e)
      } finally {
        loading.value = false
        inflight = null
      }
    })()
    return inflight
  }

  /**
   * Save part of the policy. Optimistic on success only: a 402 (not entitled), a
   * 409 (this would lock you out / needs 2FA first) or a 413 must leave the toggle
   * where it was, because the SERVER is what enforces this and the UI has no
   * business showing a guard that isn't running.
   */
  async function savePolicy(patch: PolicyUpdateRequest): Promise<{ error?: string; data?: unknown }> {
    try {
      const res = await $fetch<{ policy: SecurityPolicy }>('/api/security/policy', {
        method: 'POST',
        body: patch
      })
      policy.value = res.policy
      return {}
    } catch (e) {
      const err = e as { data?: { data?: unknown } }
      return { error: errorText(e), data: err?.data?.data }
    }
  }

  /** Re-read just the recovery bookkeeping (after generating a batch). */
  async function refreshRecovery(): Promise<void> {
    try {
      const data = await $fetch<SecurityOverviewResponse>('/api/security/overview')
      recovery.value = data.recovery
    } catch {
      // The panel's numbers can wait for the next load.
    }
  }

  function onEvent(fn: EventListener): () => void {
    listeners.add(fn)
    return () => listeners.delete(fn)
  }

  function startLive(uid: string): void {
    if (!import.meta.client) return
    if (channel && liveUid === uid) return
    stopLive()
    liveUid = uid

    channel = supabase
      .channel(`security:${uid}:${++channelSeq}`)
      .on(
        'postgres_changes',
        { event: 'INSERT', schema: 'public', table: 'user_security_events', filter: `user_id=eq.${uid}` },
        (payload) => {
          const record = rowToEvent(payload.new as EventRow)
          // The trim trigger can replay an id we already hold; de-dupe rather than
          // toast the same sign-in twice.
          if (events.value.some((e) => e.id === record.id)) return
          events.value = [record, ...events.value]
          for (const fn of listeners) fn(record)
        }
      )
      .on(
        'postgres_changes',
        { event: 'DELETE', schema: 'public', table: 'user_security_events', filter: `user_id=eq.${uid}` },
        (payload) => {
          const gone = payload.old as Partial<EventRow>
          if (gone?.id) events.value = events.value.filter((e) => e.id !== gone.id)
        }
      )
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'user_security_policy', filter: `user_id=eq.${uid}` },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            policy.value = { ...DEFAULT_SECURITY_POLICY, allowedCountries: [] }
            return
          }
          policy.value = rowToPolicy(payload.new as PolicyRow)
        }
      )
      .subscribe()
  }

  function stopLive(): void {
    if (channel) {
      void supabase.removeChannel(channel)
      channel = null
    }
    liveUid = null
  }

  /** Sign-out / account switch: drop everything, including the listeners' view. */
  function reset(): void {
    stopLive()
    policy.value = { ...DEFAULT_SECURITY_POLICY, allowedCountries: [] }
    events.value = []
    recovery.value = { remaining: 0, total: 0, createdAt: null }
    serverTier.value = 'free'
    loaded.value = false
    error.value = null
  }

  return {
    policy,
    events,
    recovery,
    serverTier,
    loading,
    loaded,
    error,
    posture,
    locationGuardArmed,
    load,
    savePolicy,
    refreshRecovery,
    onEvent,
    startLive,
    stopLive,
    reset
  }
}

function errorText(e: unknown): string {
  const err = e as { statusMessage?: string; data?: { statusMessage?: string; message?: string }; message?: string }
  return err?.data?.statusMessage ?? err?.statusMessage ?? err?.data?.message ?? err?.message ?? 'Something went wrong'
}
