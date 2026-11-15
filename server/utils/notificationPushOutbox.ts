import type { SupabaseClient } from '@supabase/supabase-js'
import type { Database } from '~/types/database.types'
import { isPushCategory } from '~/native/notificationPreferences'
import { pushToUser } from './pushSender'
import { readFcmCredentials } from './fcmPush'
import { readVapidKeys } from './webPush'

export async function deliverNotificationPushOutbox(db: SupabaseClient<Database>, now = Date.now) {
  if (!readFcmCredentials() && !readVapidKeys()) return { skipped: true, delivered: 0, deferred: 0 }
  const { data, error } = await db.rpc('claim_notification_push', { p_limit: 20 })
  if (error) throw new Error(`Push queue unavailable: ${error.message}`)
  const actorIds = [...new Set((data ?? []).map(row => row.actor_id).filter((id): id is string => !!id))]
  const profiles = actorIds.length
    ? await db.from('profiles').select('id, username').in('id', actorIds).limit(20)
    : { data: [] }
  const usernames = new Map((profiles.data ?? []).map(profile => [profile.id, profile.username]))
  const deadline = now() + 20_000
  let delivered = 0
  let deferred = 0
  for (const row of data ?? []) {
    if (now() >= deadline) break // Remaining leases expire for the next tick.
    const extras: Record<string, string | number | boolean> = {}
    if (row.data && typeof row.data === 'object' && !Array.isArray(row.data)) {
      for (const [key, value] of Object.entries(row.data)) {
        if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') extras[key] = value
      }
    }
    const username = row.actor_id ? usernames.get(row.actor_id) : null
    if (username) extras.username = username
    const result = await pushToUser(db, row.user_id, {
      title: row.title, category: isPushCategory(row.category) ? row.category : 'system',
      topic: row.category === 'messages' ? 'messages' : row.category === 'builds' || row.category === 'system' ? 'system' : 'community',
      tag: `nexow-${row.id}`, url: row.url, data: extras
    })
    if (result.reason === 'preferencesUnavailable' || result.reason === 'notConfigured' || (result.failed && !result.sent)) {
      const { error } = await db.from('notification_push_outbox').update({ lease_until: null, available_at: new Date(now() + Math.min(3600, 30 * 2 ** row.attempts) * 1000).toISOString() }).eq('id', row.id).eq('attempts', row.attempts)
      if (error) throw new Error('Could not defer push delivery')
      deferred++
    } else {
      const { error } = await db.from('notification_push_outbox').update({ delivered_at: new Date(now()).toISOString(), lease_until: null }).eq('id', row.id).eq('attempts', row.attempts)
      if (error) throw new Error('Could not acknowledge push delivery')
      delivered++
    }
  }
  return { skipped: false, delivered, deferred }
}
