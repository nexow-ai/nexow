import { serviceRoleClient } from '../../utils/supabaseService'
import { deliverNotificationPushOutbox } from '../../utils/notificationPushOutbox'
export default defineTask({
  meta: { name: 'notifications:push', description: 'Deliver queued activity, message and widget-build notifications' },
  async run(): Promise<{ result: Record<string, unknown> }> {
    try { return { result: await deliverNotificationPushOutbox(serviceRoleClient()) } }
    catch (error) {
      console.error('[notifications:push]', error instanceof Error ? error.message : 'delivery failed')
      return { result: { error: 'Push delivery could not finish' } }
    }
  }
})
