// The virtual-machine state machine. The only module the VM routes and the meter task
// call: it owns every transition of a public.virtual_machines row and the provider calls
// that back them, plus the credit metering. Mirrors the widget-app deployService shape —
// service-role DB writes, a provider behind an interface, errors recorded on the row.
//
// Persistence model (per the user's design): each PC has a suspend_mode.
//   hibernate  → stop = snapshot the disk + delete the server (cheap storage while off);
//                resume = create a fresh server FROM the snapshot, then drop the snapshot.
//   keep_alive → stop = power the server off (kept, bills ~full rate); resume = power on.
// A powered-off server still bills on every provider, so hibernate is the cheap idle state.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database, Json } from '~/types/database.types'
import type { VmOs, VmProvider, VmSize, VmSuspendMode, VmRef, VmConsole, VmCredentials } from '~/widgets/vm/types'
import { VmProviderError } from '~/widgets/vm/types'
import { creditsForVmMinutes, creditsForVmStorageMinutes } from '~/codegen/credits'
import { zeroUsage } from '~/codegen/usage'
import { sizeInfo } from '~/widgets/vm/catalog'
import { pickProvider } from './provider'
import { flushWidgetActivity, logWidgetActivity } from '../widgetActivity'
import { vmActivityScope } from '~/widgets/stats/activityKinds'
import { readVmConfig } from './config'

export type VmRow = Database['public']['Tables']['virtual_machines']['Row']
type Bag = Record<string, unknown> | null | undefined

export interface VmServiceDeps {
  supabase: SupabaseClient<Database>
  /** Cloudflare env bag (request: event.context.cloudflare.env; task: globalThis.__env__). */
  env?: Bag
  /** Test seam: supply a provider directly instead of resolving one from config/OS. */
  resolveProvider?: (os: VmOs) => VmProvider
}

const LEASE_MS = 5 * 60 * 1000

function providerFor(deps: VmServiceDeps, os: VmOs): VmProvider {
  return deps.resolveProvider ? deps.resolveProvider(os) : pickProvider(os, deps.env)
}

function refOf(row: VmRow): VmRef {
  if (!row.server_id) throw new VmProviderError('this PC has no running server')
  return { providerId: row.provider as VmRef['providerId'], serverId: row.server_id, ipv4: row.ipv4 }
}

function markupPct(deps: VmServiceDeps): number {
  return readVmConfig(deps.env).markupPct
}

function table(deps: VmServiceDeps) {
  return deps.supabase.from('virtual_machines')
}

async function patch(deps: VmServiceDeps, id: string, data: Database['public']['Tables']['virtual_machines']['Update']): Promise<VmRow> {
  const { data: row, error } = await table(deps).update(data).eq('id', id).select('*').single()
  if (error) throw createError({ statusCode: 500, statusMessage: `Could not update the PC: ${error.message}` })
  return row as VmRow
}

/** Fetch a VM owned by this user, or throw 404/403. */
export async function getOwnedVm(deps: VmServiceDeps, userId: string, id: string): Promise<VmRow> {
  const { data, error } = await table(deps).select('*').eq('id', id).maybeSingle()
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not read the PC' })
  if (!data) throw createError({ statusCode: 404, statusMessage: 'PC not found' })
  if (data.user_id !== userId) throw createError({ statusCode: 403, statusMessage: 'Not your PC' })
  return data as VmRow
}

/** List a user's PCs (newest first), excluding removed ones. */
export async function listVms(deps: VmServiceDeps, userId: string): Promise<VmRow[]> {
  const { data, error } = await table(deps)
    .select('*')
    .eq('user_id', userId)
    .neq('status', 'removed')
    .order('created_at', { ascending: false })
  if (error) throw createError({ statusCode: 500, statusMessage: 'Could not list PCs' })
  return (data ?? []) as VmRow[]
}

export interface LaunchInput {
  userId: string
  vmKey: string
  os: VmOs
  size: VmSize
  suspendMode: VmSuspendMode
  region?: string
  /** Linux login for a fresh build; never persisted, only forwarded to the provider. */
  credentials?: VmCredentials
}

/** Provision a new PC. Caller has already checked engine/terms/tier. Inserts the row,
 *  calls the provider, and lands it 'running' (or 'error'). Idempotent on (user, vmKey):
 *  an existing non-removed PC with that key is returned as-is. */
export async function launchVm(deps: VmServiceDeps, input: LaunchInput): Promise<VmRow> {
  const existing = await table(deps)
    .select('*')
    .eq('user_id', input.userId)
    .eq('vm_key', input.vmKey)
    .neq('status', 'removed')
    .maybeSingle()
  if (existing.data) return existing.data as VmRow

  const prov = providerFor(deps, input.os)
  const price = prov.priceCentsPerHour(input.size, input.os)
  const cfg = readVmConfig(deps.env)
  const region = input.region || (prov.id === 'vultr' ? cfg.vultr.region : cfg.hetzner.location)

  const { data: inserted, error: insErr } = await table(deps)
    .insert({
      user_id: input.userId,
      vm_key: input.vmKey,
      os: input.os,
      size: input.size,
      provider: prov.id,
      region,
      status: 'provisioning',
      suspend_mode: input.suspendMode,
      price_cents_per_hour: Math.max(1, Math.ceil(price)),
      lease_until: new Date(Date.now() + LEASE_MS).toISOString()
    })
    .select('*')
    .single()
  if (insErr || !inserted) {
    throw createError({ statusCode: 500, statusMessage: `Could not create the PC: ${insErr?.message ?? 'insert failed'}` })
  }
  const row = inserted as VmRow

  try {
    const ref = await prov.create({ os: input.os, size: input.size, region, credentials: input.credentials, label: `nexow-pc-${input.vmKey}` })
    return await patch(deps, row.id, {
      status: 'running',
      server_id: ref.serverId,
      ipv4: ref.ipv4 ?? null,
      running_since: new Date().toISOString(),
      last_metered_at: new Date().toISOString(),
      session_charged: 0,
      lease_until: null,
      last_error: null
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await patch(deps, row.id, { status: 'error', last_error: message.slice(0, 500), lease_until: null })
    throw createError({ statusCode: 502, statusMessage: `Provider could not create the PC: ${message}` })
  }
}

/** A short-lived console for a running PC. Throws if the PC is not running. */
export async function vmConsole(deps: VmServiceDeps, userId: string, id: string): Promise<VmConsole> {
  const row = await getOwnedVm(deps, userId, id)
  if (row.status !== 'running') {
    throw createError({ statusCode: 409, statusMessage: `PC is ${row.status}, not running` })
  }
  const prov = providerFor(deps, row.os as VmOs)
  try {
    return await prov.console(refOf(row))
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    throw createError({ statusCode: 502, statusMessage: `Could not open the console: ${message}` })
  }
}

export async function setSuspendMode(deps: VmServiceDeps, userId: string, id: string, mode: VmSuspendMode): Promise<VmRow> {
  await getOwnedVm(deps, userId, id)
  return patch(deps, id, { suspend_mode: mode })
}

/** Stop a running PC according to its suspend_mode (also used by the meter on credit
 *  exhaustion, with pauseReason='credits'). Meters the final slice first. */
export async function suspendVm(
  deps: VmServiceDeps,
  userId: string | null,
  id: string,
  pauseReason: 'user' | 'credits' | 'abuse' = 'user'
): Promise<VmRow> {
  let row = userId ? await getOwnedVm(deps, userId, id) : ((await table(deps).select('*').eq('id', id).single()).data as VmRow)
  if (row.status === 'off' || row.status === 'stopping') return row
  if (row.status !== 'running') throw createError({ statusCode: 409, statusMessage: `PC is ${row.status}` })

  // Bill the final running slice before stopping compute.
  await meterRunningVm(deps, row)
  await flushWidgetActivity()
  row = (await table(deps).select('*').eq('id', id).single()).data as VmRow

  const prov = providerFor(deps, row.os as VmOs)
  await patch(deps, id, { status: 'stopping', lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
  const ref = refOf(row)
  try {
    if (row.suspend_mode === 'hibernate') {
      const snap = await prov.snapshot(ref)
      await prov.deleteServer(ref)
      return await patch(deps, id, {
        status: 'off',
        pause_reason: pauseReason,
        server_id: null,
        snapshot_id: snap.snapshotId,
        snapshot_size_gb: snap.sizeGb || sizeInfo(row.size as VmSize).diskGb,
        running_since: null,
        last_metered_at: new Date().toISOString(),
        lease_until: null,
        last_error: null
      })
    }
    // keep_alive: power off, keep the server.
    await prov.powerOff(ref)
    return await patch(deps, id, {
      status: 'off',
      pause_reason: pauseReason,
      running_since: null,
      last_metered_at: new Date().toISOString(),
      lease_until: null,
      last_error: null
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return patch(deps, id, { status: 'error', last_error: message.slice(0, 500), lease_until: null })
  }
}

/** Resume a stopped PC: rebuild from snapshot (hibernate) or power on (keep_alive). */
export async function resumeVm(deps: VmServiceDeps, userId: string, id: string): Promise<VmRow> {
  const row = await getOwnedVm(deps, userId, id)
  if (row.status === 'running') return row
  if (row.status !== 'off' && row.status !== 'error') throw createError({ statusCode: 409, statusMessage: `PC is ${row.status}` })

  const prov = providerFor(deps, row.os as VmOs)
  await patch(deps, id, { status: 'starting', pause_reason: null, lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
  try {
    if (row.suspend_mode === 'hibernate') {
      if (!row.snapshot_id) throw new VmProviderError('this PC has no snapshot to resume from')
      const ref = await prov.create({ os: row.os as VmOs, size: row.size as VmSize, region: row.region, fromSnapshot: row.snapshot_id, label: `nexow-pc-${row.vm_key}` })
      // The running disk now holds the state; drop the snapshot so idle storage stops billing.
      const oldSnap = row.snapshot_id
      const updated = await patch(deps, id, {
        status: 'running',
        server_id: ref.serverId,
        ipv4: ref.ipv4 ?? null,
        snapshot_id: null,
        snapshot_size_gb: null,
        running_since: new Date().toISOString(),
        last_metered_at: new Date().toISOString(),
        session_charged: 0,
        lease_until: null,
        last_error: null
      })
      try {
        await prov.deleteSnapshot(oldSnap)
      } catch {
        // Non-fatal: the sweep's reconcile will not retry this, but a dangling snapshot
        // only costs cheap storage; leave it rather than fail a successful resume.
      }
      return updated
    }
    // keep_alive: power the kept server back on.
    await prov.powerOn(refOf(row))
    return await patch(deps, id, {
      status: 'running',
      running_since: new Date().toISOString(),
      last_metered_at: new Date().toISOString(),
      session_charged: 0,
      lease_until: null,
      last_error: null
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    await patch(deps, id, { status: 'error', last_error: message.slice(0, 500), lease_until: null })
    throw createError({ statusCode: 502, statusMessage: `Could not resume the PC: ${message}` })
  }
}

/** Permanently remove a PC: delete the server and/or snapshot, then tombstone the row to
 *  'removed'. Idempotent and safe to retry from the sweep. This is the ONLY path that
 *  destroys user data, and it is reached only from an explicit remove (Library delete). */
export async function removeVm(deps: VmServiceDeps, userId: string | null, id: string): Promise<VmRow> {
  const row = userId ? await getOwnedVm(deps, userId, id) : ((await table(deps).select('*').eq('id', id).single()).data as VmRow)
  if (row.status === 'removed') return row

  // Final meter if it was still running.
  if (row.status === 'running') {
    try {
      await meterRunningVm(deps, row)
      await flushWidgetActivity()
    } catch {
      // never block teardown on a billing hiccup
    }
  }
  await patch(deps, id, { status: 'removing', lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
  const prov = providerFor(deps, row.os as VmOs)
  try {
    if (row.server_id) await prov.deleteServer({ providerId: row.provider as VmRef['providerId'], serverId: row.server_id })
    if (row.snapshot_id) await prov.deleteSnapshot(row.snapshot_id)
    return await patch(deps, id, {
      status: 'removed',
      server_id: null,
      snapshot_id: null,
      running_since: null,
      lease_until: null,
      last_error: null
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    // Leave status 'removing' with a lease so the sweep retries the teardown.
    await patch(deps, id, { last_error: message.slice(0, 500), attempts: (row.attempts ?? 0) + 1, lease_until: new Date(Date.now() + LEASE_MS).toISOString() })
    throw createError({ statusCode: 502, statusMessage: `Could not fully remove the PC: ${message}` })
  }
}

/** Permanently remove the PC a widget's code points at, resolved by vm_key for this user.
 *  No-op when no live machine matches (already gone). Used by the Library-entry delete. */
export async function removeVmByKey(deps: VmServiceDeps, userId: string, vmKey: string): Promise<VmRow | null> {
  const { data } = await table(deps)
    .select('id')
    .eq('user_id', userId)
    .eq('vm_key', vmKey)
    .neq('status', 'removed')
    .maybeSingle()
  if (!data) return null
  return removeVm(deps, userId, data.id)
}

// ── metering ──────────────────────────────────────────────────────────────────────────

function minutesBetween(fromIso: string | null, to: number): number {
  if (!fromIso) return 0
  return Math.max(0, (to - new Date(fromIso).getTime()) / 60_000)
}

function epochMinute(now: number): number {
  return Math.floor(now / 60_000)
}

/** Keep a detail row for one meter tick in this many (the charts count every tick). */
const VM_DETAIL_EVERY_MINUTES = 15

/** A PC's charge in its widget's Stats tab. The widget's code carries the vm key, so the
 *  machine's spend is filed under `vm:<key>` and the tab asks for that scope. Best-effort. */
function logVmActivity(row: VmRow, kind: 'vm-run' | 'vm-storage', credits: number, minutes: number, now: number, extra: Record<string, unknown>): void {
  // A routine tick is counted, not listed; a catch-up (a stop, a missed sweep) is always listed.
  const listed = minutes > 1.5 || epochMinute(now) % VM_DETAIL_EVERY_MINUTES === 0
  logWidgetActivity({
    userId: row.user_id,
    scopeKey: vmActivityScope(row.vm_key),
    category: 'compute',
    kind,
    name: `${row.os} · ${row.size}`,
    status: 'ok',
    credits,
    durationMs: Math.round(minutes * 60_000),
    detail: listed,
    details: { vmId: row.id, provider: row.provider, os: row.os, size: row.size, region: row.region, ...extra }
  })
}

/** Mirror a VM charge into the user's own spend history (Account → Usage). `debit_credits`
 *  writes the server-side ledger (ai_usage_events), but the Usage tab reads the replicated
 *  `user_docs` 'usage' collection instead, so VM time would never show there without this.
 *  The meter ticks every minute, so rather than one event per tick — which would blow the
 *  client's 2000-event cap in ~1.3 days and evict real history — we keep ONE cumulative
 *  doc per machine (keyed by its id) and accumulate the credits it has cost over its whole
 *  life (running + storage). Best-effort: spend history is advisory and must never break
 *  the meter. */
async function recordVmSpend(deps: VmServiceDeps, row: VmRow, addedCredits: number, now: number): Promise<void> {
  if (addedCredits <= 0) return
  const docId = `vm:${row.id}`
  try {
    const { data: existing } = await deps.supabase
      .from('user_docs')
      .select('data')
      .eq('user_id', row.user_id)
      .eq('collection', 'usage')
      .eq('doc_id', docId)
      .maybeSingle()
    const prev = Number((existing?.data as { credits?: number } | null)?.credits ?? 0)
    const event = {
      id: docId,
      time: row.created_at ? new Date(row.created_at).getTime() : now,
      kind: 'vm',
      mode: 'platform',
      model: `${row.provider}:${row.os}:${row.size}`,
      label: `PC ${row.os} (${row.size})`,
      usage: zeroUsage(),
      credits: prev + addedCredits
    }
    await deps.supabase.from('user_docs').upsert(
      {
        user_id: row.user_id,
        collection: 'usage',
        doc_id: docId,
        data: event as unknown as Json,
        deleted: false,
        origin: 'server:vm-meter'
      },
      { onConflict: 'user_id,collection,doc_id' }
    )
  } catch {
    // spend history is advisory — a miss must never interrupt metering
  }
}

/** Debit the credits accrued by a running PC since it started, charging only the delta
 *  past what this session has already paid. Returns the resulting balance and whether the
 *  account can still afford another minute. */
export async function meterRunningVm(deps: VmServiceDeps, row: VmRow): Promise<{ balance: number; affordNext: boolean }> {
  const now = Date.now()
  const mk = markupPct(deps)
  const price = row.price_cents_per_hour
  const owed = creditsForVmMinutes(price, minutesBetween(row.running_since, now), mk)
  const delta = owed - (row.session_charged ?? 0)
  const perMinute = Math.max(1, creditsForVmMinutes(price, 1, mk))

  if (delta <= 0) {
    const bal = await currentBalance(deps, row.user_id)
    return { balance: bal, affordNext: bal >= perMinute }
  }

  const { data, error } = await deps.supabase.rpc('debit_credits', {
    p_user_id: row.user_id,
    p_amount: delta,
    p_kind: 'vm',
    p_model: `${row.provider}:${row.os}:${row.size}`,
    p_label: `PC ${row.os} (${row.size})`,
    p_usage: { minutes: Math.round(minutesBetween(row.running_since, now)), vmId: row.id } as Json,
    p_idempotency_key: `vm:${row.id}:${epochMinute(now)}`
  })
  if (error) {
    // Ledger hiccup — do not advance session_charged; next tick retries the same delta.
    return { balance: await currentBalance(deps, row.user_id), affordNext: true }
  }
  const balance = Number(data ?? 0)
  // Read before the patch below moves last_metered_at: how much time this charge covers.
  const sinceLastMeter = minutesBetween(row.last_metered_at ?? row.running_since, now)
  const sessionMinutes = Math.round(minutesBetween(row.running_since, now))
  // Treat the full delta as billed (any uncollectable remainder when the balance hit 0 is
  // forgiven — never over-charge the user), so we don't re-attempt the unpayable part.
  await patch(deps, row.id, { session_charged: owed, last_metered_at: new Date(now).toISOString() })
  await recordVmSpend(deps, row, delta, now)
  logVmActivity(row, 'vm-run', delta, sinceLastMeter, now, {
    sessionMinutes,
    pricePerHourCents: row.price_cents_per_hour
  })
  return { balance, affordNext: balance >= perMinute }
}

/** Debit the cheap storage cost of a hibernated PC since it was last metered. Never
 *  suspends or deletes on exhaustion — a stopped PC's data is not destroyed for want of
 *  credits; the charge simply clamps to the remaining balance. */
export async function meterHibernatedVm(deps: VmServiceDeps, row: VmRow): Promise<void> {
  if (!row.snapshot_id || !row.snapshot_size_gb) return
  const now = Date.now()
  const prov = providerFor(deps, row.os as VmOs)
  const minutes = minutesBetween(row.last_metered_at ?? row.updated_at, now)
  const owed = creditsForVmStorageMinutes(prov.snapshotCentsPerGbMonth(), Number(row.snapshot_size_gb), minutes, markupPct(deps))
  if (owed <= 0) return
  const { error } = await deps.supabase.rpc('debit_credits', {
    p_user_id: row.user_id,
    p_amount: owed,
    p_kind: 'vm',
    p_model: `${row.provider}:${row.os}:storage`,
    p_label: `PC ${row.os} storage`,
    p_usage: { storageGb: Number(row.snapshot_size_gb), minutes: Math.round(minutes) } as Json,
    p_idempotency_key: `vmstore:${row.id}:${epochMinute(now)}`
  })
  if (!error) {
    await patch(deps, row.id, { last_metered_at: new Date(now).toISOString() })
    await recordVmSpend(deps, row, owed, now)
    logVmActivity(row, 'vm-storage', owed, minutes, now, { storageGb: Number(row.snapshot_size_gb) })
  }
}

async function currentBalance(deps: VmServiceDeps, userId: string): Promise<number> {
  const { data } = await deps.supabase.from('credit_accounts').select('balance').eq('user_id', userId).maybeSingle()
  return Number(data?.balance ?? 0)
}
