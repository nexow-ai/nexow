// The phones sweep — the production driver of server/utils/phones/advance.ts.
// Fired every minute on the same cron trigger as the other sweeps; claims the
// rows whose next step is due and advances each one step, under a per-step
// deadline and a wall-clock budget sized for a slot shared with four other tasks.
//
// Its distinct job: the phones nobody is watching. A streaming browser drives its
// own phone through /sync and /heartbeat; this is what meters, idle-saves and
// tears down the ones whose tab was closed.

import { serviceRoleClient } from '../../utils/supabaseService'
import { phonesConfig } from '../../utils/phones/config'
import { phoneDeps, runPhoneStep } from '../../utils/phones/runner'
import { phonesTableMissing, type PhoneRow } from '../../utils/phones/claim'

const BATCH = 20
/** Stop CLAIMING past this; a claim this invocation cannot finish costs the row
 *  a lease period of delay. */
const SWEEP_BUDGET_MS = 40_000
const MESSAGES_RETENTION_MS = 90 * 24 * 60 * 60 * 1000

export default defineTask({
  meta: {
    name: 'phones:tick',
    description: 'Advance due phones (provisioning, metering, idle save, teardown)'
  },
  async run() {
    const summary: { due: number; ok: number; failed: number; raced: number; deferred: number; error?: string } = {
      due: 0,
      ok: 0,
      failed: 0,
      raced: 0,
      deferred: 0
    }

    const config = phonesConfig()
    if (!config) return { result: { ...summary, error: 'not configured' } }

    let db
    try {
      db = serviceRoleClient()
    } catch (err) {
      summary.error = err instanceof Error ? err.message : String(err)
      return { result: summary }
    }

    const nowIso = new Date().toISOString()
    // The ISO timestamp is double-quoted: colons are reserved in PostgREST's or= grammar.
    const leaseFree = `lease_until.is.null,lease_until.lt."${nowIso}"`
    const { data, error } = await db
      .from('phones')
      .select('*')
      .neq('status', 'error')
      .lte('next_run_at', nowIso)
      .or(leaseFree)
      .order('next_run_at', { ascending: true })
      .limit(BATCH)
    if (error) {
      if (error.code === '42703' || phonesTableMissing(error)) {
        console.warn('[phones:tick] schema is behind the code — apply migration 0170 (phones)')
      }
      summary.error = error.message
      return { result: summary }
    }
    const rows = (data ?? []) as PhoneRow[]
    // A FAILED phone that still holds a number keeps paying its rent or lets the
    // number go (stepError) — never a billed number nobody can use. Few rows; a
    // second small scan keeps the main one's index-friendly filter.
    const { data: held } = await db
      .from('phones')
      .select('*')
      .eq('status', 'error')
      .not('twilio_number_sid', 'is', null)
      .lte('next_run_at', nowIso)
      .or(leaseFree)
      .order('next_run_at', { ascending: true })
      .limit(5)
    for (const row of (held ?? []) as PhoneRow[]) if (!rows.some((r) => r.id === row.id)) rows.push(row)
    summary.due = rows.length

    const deps = phoneDeps(db, config)
    const startedAt = Date.now()
    for (const row of rows) {
      if (Date.now() - startedAt > SWEEP_BUDGET_MS) {
        summary.deferred++
        continue
      }
      try {
        const result = await runPhoneStep(db, row, deps, 'task:phones:tick', { requireDue: true })
        if (result.kind === 'busy') summary.raced++
        else summary.ok++
      } catch (err) {
        console.warn('[phones:tick] step failed', row.id, err instanceof Error ? err.message : err)
        summary.failed++
      }
    }

    // Retention (best-effort): old inbox rows age out.
    await db
      .from('phone_messages')
      .delete()
      .lt('created_at', new Date(Date.now() - MESSAGES_RETENTION_MS).toISOString())

    if (summary.failed || summary.deferred) console.warn('[phones:tick]', JSON.stringify(summary))
    return { result: summary }
  }
})
