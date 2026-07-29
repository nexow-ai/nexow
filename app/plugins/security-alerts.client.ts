// Security alerts: the live half of the account's activity log (Supporter).
//
// Mirrors devices.client.ts — go live for the signed-in account, tear down on sign
// out — but the payload is different: user_security_events rows arriving over
// Realtime become durable notices, so a sign-in from a country you have never used
// reaches every screen you have open, and is still in the Notices log tomorrow.
//
// Two deliberate omissions:
//
//   * 'new_device' is NOT toasted here. The device ledger already announces an
//     unrecognised browser to EVERY account (devices.client.ts), free of charge, and
//     paying for alerts must not mean hearing the same thing twice. The event is
//     still recorded — the log is the thing you scroll back through.
//   * 'policy_changed' and 'recovery_generated' are not toasted either: you are the
//     one who just did them, and a toast confirming your own click in the panel you
//     are looking at is noise. They stay in the log, which is where "when did I turn
//     this on?" gets answered.
//
// Everything else is something you might not have done, which is exactly what an
// alert is for.

import { notify } from '~/utils/notify'
import { EVENT_ICONS, type SecurityEventKind, type SecurityEventRecord } from '~/utils/security/securityContract'

/** Recorded, but not worth interrupting anyone for. See the header. */
const SILENT: readonly SecurityEventKind[] = ['new_device', 'policy_changed', 'recovery_generated']

export default defineNuxtPlugin((nuxtApp) => {
  const user = useSupabaseUser()
  const security = useSecurityCenter()
  const { openSettings } = useSettings()

  const i18n = nuxtApp.$i18n as { t?: (key: string, named?: Record<string, unknown>) => string } | undefined
  const t = (key: string, fallback: string, named?: Record<string, unknown>) =>
    i18n?.t?.(key, named ?? {}) ?? fallback

  let currentUid: string | null = null
  let unlisten: (() => void) | null = null

  /** "Chrome · macOS — Madrid, Spain" — whatever of it we actually know. */
  function describe(event: SecurityEventRecord): string {
    const where = [event.city, event.country ?? event.countryCode].filter(Boolean).join(', ')
    return [event.subject, where, event.ip].filter(Boolean).join(' · ')
  }

  function announce(event: SecurityEventRecord): void {
    if (SILENT.includes(event.kind)) return
    notify({
      level: event.severity === 'critical' ? 'error' : event.severity === 'warning' ? 'warn' : 'info',
      title: t(`account.security.events.${event.kind}`, 'Security activity'),
      description: describe(event) || undefined,
      kind: 'alert',
      source: 'security',
      meta: {
        kind: event.kind,
        ...(event.countryCode ? { country: event.countryCode } : {}),
        ...(event.ip ? { ip: event.ip } : {})
      },
      // A security alert must survive someone looking away, and two events landing
      // together must produce two notices — the same-title throttle would swallow
      // the second.
      duration: 0,
      force: true,
      actions: [
        {
          label: t('account.security.events.review', 'Review security'),
          onClick: () => openSettings('security')
        }
      ]
    })
  }

  function start(uid: string): void {
    stop()
    currentUid = uid
    unlisten = security.onEvent(announce)
    security.startLive(uid)
    // The overview read is what tells us whether alerts are even on; it also fills
    // the panel so opening Security is instant rather than a spinner.
    void security.load()
  }

  function stop(): void {
    unlisten?.()
    unlisten = null
    currentUid = null
    security.stopLive()
  }

  watch(
    user,
    (u) => {
      const uid = u?.sub ?? (u as { id?: string } | null)?.id ?? null
      if (!uid) {
        stop()
        security.reset()
        useMfa().reset()
        return
      }
      if (uid === currentUid) return
      // A different account on the same browser: a whole new log and a whole new
      // two-factor answer. Reset before starting so nothing leaks across the swap.
      security.reset()
      useMfa().reset()
      start(uid)
    },
    { immediate: true }
  )

  if (import.meta.hot) import.meta.hot.dispose(() => stop())
})
