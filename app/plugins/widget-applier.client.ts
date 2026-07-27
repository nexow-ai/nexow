// Remote-apply hook for the 'widget' collection: when the replicator applies widget
// docs another device (or the server-side build sweep) wrote, reconcile each widget's
// in-memory conversation so a thread or a finished build becomes visible HERE.
//
// Why this has to exist. The replicator already fanned widget changes out as a per-id
// cross-tab ping, but the only subscriber that adopted a remote thread lived inside
// WidgetsPromptChat — a component mounted only when the widget is ALREADY showing its
// chat. So the conversation was reachable only by a device that had already decided to
// display it, and the flush tiers guarantee the wrong order on a second device: the
// widget box arrives over the layout channel (400-500ms) before its record arrives over
// the doc feed (1000ms). The box mounted, found no conversation, rendered the welcome
// hero, and nothing ever looked again — the thread sat on the device, invisible, until a
// full page reload. That is the "I don't see the widget's chat on my other device" bug.
//
// Registered from a plugin because the reconcile needs Nuxt context (useState), which
// the replicator deliberately doesn't have — same shape as connections-applier.

import { registerCollectionApplier } from '~/sync/replicator'
import { hydrateWidgetThread } from '~/composables/widgets/useWidgetThread'

export default defineNuxtPlugin((nuxtApp) => {
  registerCollectionApplier('widget', (ids) => {
    void nuxtApp.runWithContext(async () => {
      // Sequential on purpose: these are cheap in-memory reads against the doc cache,
      // and a batch touching many widgets should not fan out a burst of work.
      for (const id of ids) {
        try {
          await hydrateWidgetThread(id)
        } catch (err) {
          // One bad widget must not stop the rest of the batch; the next ping (or a
          // reload) retries. Never throw out of an applier — the replicator treats a
          // throwing applier as a failed apply for the whole pull.
          console.warn('[nexow] could not apply a remote widget change live', id, err)
        }
      }
    })
  })
})
