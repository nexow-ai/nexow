// calls:tick — the minute sweep for DM calls (20261116100000_dm_calls.sql): unanswered rings
// become `missed`, and active calls whose heartbeat went quiet (closed laptop, dead network)
// end. One service-role RPC, idempotent, so overlapping ticks are harmless.

import { serviceRoleClient } from '../../utils/supabaseService'

export default defineTask({
  meta: {
    name: 'calls:tick',
    description: 'Missed rings and quiet DM calls'
  },
  async run(): Promise<{ result: Record<string, unknown> }> {
    try {
      const db = serviceRoleClient()
      const { data, error } = await db.rpc('close_stale_calls')
      if (error) {
        // Before the migration reaches the database the function doesn't exist: nothing to do.
        if (error.code === 'PGRST202') return { result: { skipped: 'close_stale_calls missing' } }
        console.error('[calls:tick]', error.message)
        return { result: { error: error.message } }
      }
      return { result: { closed: data ?? 0 } }
    } catch (err) {
      console.error('[calls:tick]', err instanceof Error ? err.message : err)
      return { result: { error: 'failed' } }
    }
  }
})
