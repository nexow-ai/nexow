// Forward notify() notices to Nuxt UI's toaster (provided by <UApp>). Plain util
// modules call notify() (see app/utils/notify.ts); this is the one place that
// knows about the UI so those modules stay Vue-free. Every notice that reaches
// the sink (i.e. was actually shown) is also recorded into the account's durable
// notice history surfaced in Account → Notices.
import { registerNotifySink, type AppNotice, type NotifyLevel } from '~/utils/notify'
import type { NoticeKind } from '~/account/noticeEvent'
import type { HapticPattern } from '~/composables/native/useHaptics'

const COLOR: Record<NotifyLevel, 'error' | 'warning' | 'success' | 'info'> = {
  error: 'error',
  warn: 'warning',
  success: 'success',
  info: 'info'
}

/** What an untagged notice is about, as far as the level lets us tell: a failure is an
 *  error, a warning wants attention, anything else is just the platform talking. */
function kindForLevel(level: NotifyLevel): NoticeKind {
  return level === 'error' ? 'error' : level === 'warn' ? 'alert' : 'system'
}

/** Only the notices that carry consequence get a buzz. Routine info/success
 *  chatter stays silent — a phone that vibrates on every toast is a phone the
 *  user turns haptics off on. */
const HAPTIC_FOR: Partial<Record<NotifyLevel, HapticPattern>> = {
  error: 'error',
  warn: 'warn'
}

export default defineNuxtPlugin(() => {
  const toast = useToast()
  const history = useNoticeHistory()
  const { haptic } = useHaptics()
  registerNotifySink((n: AppNotice) => {
    const buzz = HAPTIC_FOR[n.level]
    if (buzz) haptic(buzz)
    if (n.record !== false) {
      history.record({
        level: n.level,
        kind: n.kind ?? kindForLevel(n.level),
        source: n.source ?? 'app',
        title: n.title,
        ...(n.description ? { description: n.description } : {}),
        ...(n.meta ? { meta: n.meta } : {})
      })
    }
    toast.add({
      title: n.title,
      description: n.description,
      color: COLOR[n.level],
      ...(n.duration != null ? { duration: n.duration } : {}),
      ...(n.onClick ? { onClick: n.onClick, class: 'cursor-pointer' } : {}),
      ...(n.actions?.length
        ? {
            actions: n.actions.map((a) => ({
              label: a.label,
              color: 'neutral' as const,
              variant: 'outline' as const,
              onClick: a.onClick
            }))
          }
        : {}),
      icon:
        n.level === 'error'
          ? 'i-lucide-circle-alert'
          : n.level === 'warn'
            ? 'i-lucide-triangle-alert'
            : n.level === 'success'
              ? 'i-lucide-circle-check'
              : 'i-lucide-info'
    })
  })
})
