// The virtual-machine meter + reconcile sweep. Fired every minute by a Cloudflare Cron
// Trigger (declared in wrangler.jsonc; wired through nuxt.config scheduledTasks on the
// `* * * * *` key alongside widgets:build). Two jobs:
//
//   1. Meter — debit each running PC the credits it accrued since its last tick, and when
//      the account can no longer afford the next minute, auto-suspend it per its
//      suspend_mode (snapshot+delete or power-off) with pause_reason='credits'. Hibernated
//      PCs are charged the cheap snapshot-storage rate; they are NEVER destroyed for want
//      of credits (that would delete user data) — the charge simply clamps to the balance.
//   2. Reconcile — retry a stuck teardown ('removing' past its lease) and flag a mid-
//      transition row whose lease expired ('provisioning'/'stopping'/'starting') as
//      'error' so the owner can retry rather than being billed for a ghost.
//
// Uses the service-role client (no request event). Each row is isolated so one failure
// can't abort the batch, and the run is time-bounded.

import { serviceRoleClient } from '../../utils/supabaseService'
import { flushWidgetActivity } from '../../utils/widgetActivity'
import {
  meterRunningVm,
  meterHibernatedVm,
  suspendVm,
  removeVm,
  type VmRow,
  type VmServiceDeps
} from '../../utils/vm/service'

const BATCH = 200
const SWEEP_BUDGET_MS = 50_000

export default defineTask({
  meta: {
    name: 'vms:meter',
    description: 'Meter running PCs, auto-suspend on exhausted credits, reconcile stuck VMs'
  },
  async run() {
    const summary = { metered: 0, suspended: 0, storage: 0, reconciled: 0, errors: [] as string[] }

    let supabase
    try {
      supabase = serviceRoleClient()
    } catch (err) {
      return { result: { errors: [err instanceof Error ? err.message : String(err)] } }
    }
    const env = (globalThis as { __env__?: Record<string, unknown> }).__env__
    const deps: VmServiceDeps = { supabase, env }

    const { data, error } = await supabase
      .from('virtual_machines')
      .select('*')
      .in('status', ['running', 'off', 'stopping', 'starting', 'provisioning', 'removing'])
      .order('updated_at', { ascending: true })
      .limit(BATCH)
    if (error) return { result: { errors: [error.message] } }

    const started = Date.now()
    const nowMs = Date.now()
    for (const row of (data ?? []) as VmRow[]) {
      if (Date.now() - started > SWEEP_BUDGET_MS) break
      try {
        if (row.status === 'running') {
          const { affordNext } = await meterRunningVm(deps, row)
          summary.metered++
          if (!affordNext) {
            await suspendVm(deps, null, row.id, 'credits')
            summary.suspended++
          }
        } else if (row.status === 'off' && row.suspend_mode === 'hibernate' && row.snapshot_id) {
          await meterHibernatedVm(deps, row)
          summary.storage++
        } else if (row.status === 'removing' && leaseExpired(row, nowMs)) {
          await removeVm(deps, null, row.id).catch(() => {})
          summary.reconciled++
        } else if (
          (row.status === 'provisioning' || row.status === 'stopping' || row.status === 'starting') &&
          leaseExpired(row, nowMs)
        ) {
          await supabase
            .from('virtual_machines')
            .update({ status: 'error', last_error: `stuck in ${row.status} past lease`, lease_until: null })
            .eq('id', row.id)
          summary.reconciled++
        }
      } catch (err) {
        summary.errors.push(`${row.id}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    // Activity rows the meter queued (Stats tab): a task has no waitUntil, so write them now.
    await flushWidgetActivity()
    return { result: summary }
  }
})

function leaseExpired(row: VmRow, nowMs: number): boolean {
  return !row.lease_until || new Date(row.lease_until).getTime() < nowMs
}
