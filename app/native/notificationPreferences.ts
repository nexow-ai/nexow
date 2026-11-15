/** Account-level delivery preferences; the inbox remains a separate record. */
export const PUSH_CATEGORIES = ['likes', 'comments', 'follows', 'messages', 'builds', 'mentions', 'invitations', 'alerts', 'system'] as const
export type PushCategory = typeof PUSH_CATEGORIES[number]
export type NotificationPreferences = Record<PushCategory, boolean>
export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = {
  likes: false, comments: true, follows: false, messages: true, builds: true,
  mentions: true, invitations: true, alerts: true, system: true
}
export function isPushCategory(value: unknown): value is PushCategory {
  return typeof value === 'string' && (PUSH_CATEGORIES as readonly string[]).includes(value)
}
export function notificationPreferences(raw: unknown): NotificationPreferences {
  const input = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {}
  return Object.fromEntries(PUSH_CATEGORIES.map(key => [key,
    typeof input[key] === 'boolean' ? input[key] : DEFAULT_NOTIFICATION_PREFERENCES[key]
  ])) as NotificationPreferences
}
