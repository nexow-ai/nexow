// Ask the browser to mark this origin's storage as persistent, so the user's
// generated widget code, BYOK credentials and dashboard layout aren't silently
// evicted under storage pressure (the default "best-effort" bucket can be cleared
// when disk runs low). Best-effort and idempotent: we only request when not
// already persisted (Firefox prompts; Chromium grants based on engagement with no
// prompt), and unsupported browsers simply no-op.
import { notify } from '~/utils/notify'

export default defineNuxtPlugin(() => {
  const sm = typeof navigator !== 'undefined' ? navigator.storage : undefined
  if (!sm?.persist || !sm.persisted) return
  sm.persisted()
    .then((already) => {
      if (!already) return sm.persist()
    })
    .catch(() => {
      // Storage Manager unavailable / denied — nothing actionable.
    })

  // One-shot estimate at boot: warn before the quota wall so a user can export a
  // backup / free space before writes start silently failing (SCALABILITY #22).
  sm.estimate?.()
    .then((est) => {
      const { usage, quota } = est ?? {}
      if (!usage || !quota) return
      const pct = usage / quota
      if (pct >= 0.8) {
        notify({
          level: 'warn',
          title: 'Browser storage is almost full',
          description: `Nexow is using about ${Math.round(pct * 100)}% of the available space. Export a backup from Settings and clear space so new widgets and changes keep saving.`
        })
      }
    })
    .catch(() => {
      /* estimate unsupported / denied — nothing actionable */
    })
})
