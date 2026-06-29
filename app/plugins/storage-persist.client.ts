// Ask the browser to mark this origin's storage as persistent, so the user's
// generated widget code, BYOK credentials and dashboard layout aren't silently
// evicted under storage pressure (the default "best-effort" bucket can be cleared
// when disk runs low). Best-effort and idempotent: we only request when not
// already persisted (Firefox prompts; Chromium grants based on engagement with no
// prompt), and unsupported browsers simply no-op.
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
})
