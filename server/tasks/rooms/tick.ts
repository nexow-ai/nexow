// rooms:tick — the minute sweep for community room live sessions (0211's public.rooms_tick):
// "starting soon" reminders to the RSVPs of a scheduled live, schedules that lapsed, cards
// whose countdown moved on, and live sessions whose host went quiet (until 0211 those closed
// only when someone looked). All of it is one service-role RPC, so a slow tick can't overlap
// itself into double reminders (rooms_tick claims schedules with FOR UPDATE SKIP LOCKED).

import { serviceRoleClient } from '../../utils/supabaseService'

export default defineTask({
  meta: {
    name: 'rooms:tick',
    description: 'Room live reminders, lapsed schedules and quiet sessions'
  },
  async run() {
    try {
      const db = serviceRoleClient()
      const { data, error } = await db.rpc('rooms_tick')
      if (error) {
        // Before 0211 reaches the database the function doesn't exist: nothing to do yet.
        if (error.code === 'PGRST202') return { result: { skipped: 'rooms_tick missing' } }
        console.error('[rooms:tick]', error.message)
        return { result: { error: error.message } }
      }
      return { result: data ?? {} }
    } catch (err) {
      console.error('[rooms:tick]', err instanceof Error ? err.message : err)
      return { result: { error: 'failed' } }
    }
  }
})
