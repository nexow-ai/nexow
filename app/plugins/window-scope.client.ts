// Drop any stale localStorage copies of per-window view keys (open panels / panel
// widths) left behind by an older build. They now live in sessionStorage; a lingering
// localStorage copy would keep leaking into the cloud-sync bundle. Idempotent one-shot.
// See app/utils/persistence/windowScope.ts.

import { migrateWindowScopedLocalStorage } from '~/utils/persistence/windowScope'

export default defineNuxtPlugin(() => {
  migrateWindowScopedLocalStorage()
})
