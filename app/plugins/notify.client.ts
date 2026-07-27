// Forward notify() notices to Nuxt UI's toaster (provided by <UApp>). Plain util
// modules call notify() (see app/utils/notify.ts); this is the one place that
// knows about the UI so those modules stay Vue-free. Every notice that reaches
// the sink (i.e. was actually shown) is also recorded into the device-local
// history surfaced in Account → Notices.
import { registerNotifySink, type NotifyLevel } from '~/utils/notify'

const COLOR: Record<NotifyLevel, 'error' | 'warning' | 'success' | 'info'> = {
  error: 'error',
  warn: 'warning',
  success: 'success',
  info: 'info'
}

export default defineNuxtPlugin(() => {
  const toast = useToast()
  const history = useNoticeHistory()
  registerNotifySink((n) => {
    history.record(n)
    toast.add({
      title: n.title,
      description: n.description,
      color: COLOR[n.level],
      ...(n.duration != null ? { duration: n.duration } : {}),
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
