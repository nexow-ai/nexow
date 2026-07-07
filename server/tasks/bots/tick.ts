// The bots scheduler sweep. Fired every minute by a Cloudflare Cron
// Trigger (declared in wrangler.jsonc; Nitro's scheduledTasks wires this task to
// the Worker's scheduled() handler). Selects the enabled bots that are due
// (next_run_at <= now) and runs each; per-bot intervals are enforced by the
// next_run_at pointer, so a 15m bot only actually runs every 15m even though
// the sweep fires each minute.
//
// Uses the service-role client (no request event here) and runs sequentially over
// a bounded batch, isolating each bot so one failure can't abort the sweep.

import { serviceRoleClient } from '../../utils/supabaseService'
import { runAndPersistBot } from '../../utils/botRunner'

// Bound one sweep so a backlog can't blow the scheduled invocation's CPU budget;
// leftovers stay due and are picked up on the next minute's sweep.
const BATCH = 50

export default defineTask({
  meta: {
    name: 'bots:tick',
    description: 'Run due bots (Tier-1 processors)'
  },
  async run() {
    const supabase = serviceRoleClient()
    const nowIso = new Date().toISOString()
    const summary: { due: number; ok: number; failed: number; error?: string } = { due: 0, ok: 0, failed: 0 }

    const { data, error } = await supabase
      .from('bots')
      .select('*')
      .eq('enabled', true)
      .lte('next_run_at', nowIso)
      .order('next_run_at', { ascending: true })
      .limit(BATCH)

    if (error) {
      summary.error = error.message
      return { result: summary }
    }
    const rows = data ?? []
    summary.due = rows.length

    for (const row of rows) {
      try {
        const { outcome } = await runAndPersistBot(supabase, row, Date.now())
        if (outcome.status === 'error') summary.failed++
        else summary.ok++
      } catch {
        // A DB error for one bot shouldn't abort the whole sweep.
        summary.failed++
      }
    }

    return { result: summary }
  }
})
