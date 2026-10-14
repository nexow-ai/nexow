// Start an account-scoped background service AFTER the app has booted, not at the moment
// the session claims first appear.
//
// A handful of plugins (bot signals, bot fleet, agent deployments, Copilot runs, widget
// build jobs) each open a Realtime channel and fire a query the instant the user id is
// known. That moment is the START of the cloud pull: all of it lands on the same HTTP
// connections and the same main thread as the hydration the splash is waiting on, and
// nothing painted on the first frame reads their results. They are not needed until the
// workspace has mounted, so they wait for `bootState === 'ready'` and then for an idle
// slice (capped by `deadlineMs`, so a permanently busy page still starts them).
//
// Semantics are those of the `watch(userId, id => id ? start(id) : stop(), { immediate })`
// this replaces: sign-out calls `stop()`, a different account calls `start(newId)` (the
// service replaces its own previous subscription), and a re-hydration of the SAME account
// (reload-free account switching boots through 'hydrating' again) never restarts it.

import { watch, type Ref, type WatchStopHandle } from 'vue'
import { useAppBoot } from '~/composables/account/useAppBoot'
import { whenIdle } from '~/utils/idle'

/** Long enough to land after the first wave of widget mounts, short enough that the
 *  services are live within a couple of seconds of the workspace appearing. */
export const BOOT_DEFER_DEADLINE_MS = 1500

export function startWhenBooted(
  userId: Readonly<Ref<string | null | undefined>>,
  start: (id: string) => void,
  stop: () => void,
  deadlineMs: number = BOOT_DEFER_DEADLINE_MS
): WatchStopHandle {
  const { bootState } = useAppBoot()
  let startedFor: string | null = null
  let cancelIdle: (() => void) | null = null

  const sync = () => {
    const id = userId.value || null
    if (!id) {
      cancelIdle?.()
      cancelIdle = null
      startedFor = null
      stop()
      return
    }
    if (id === startedFor) return
    if (bootState.value !== 'ready') return // re-evaluated when the boot state flips
    cancelIdle?.()
    cancelIdle = whenIdle(() => {
      cancelIdle = null
      if ((userId.value || null) !== id || startedFor === id) return
      startedFor = id
      start(id)
    }, deadlineMs)
  }

  return watch([userId, bootState], sync, { immediate: true })
}
