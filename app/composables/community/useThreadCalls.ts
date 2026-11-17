// The finished calls of one conversation, for the call lines in its thread. Reloads when the
// thread changes and when a call you were on finishes.

import { callsConfigured, useCall } from '~/composables/community/useCall'
import { getCallHistory } from '~/community/calls/callApi'
import type { ThreadCall } from '~/utils/community/threadCalls'

export function useThreadCalls(scope: () => { peer?: string, group?: string }) {
  const calls = ref<ThreadCall[]>([])
  const call = useCall()
  let seq = 0

  async function load(): Promise<void> {
    if (!callsConfigured()) return
    const s = scope()
    if (!s.peer && !s.group) return
    const mine = ++seq
    try {
      const res = await getCallHistory<ThreadCall>(undefined, { ...s, limit: 50 })
      if (mine === seq) calls.value = res.calls
    } catch {
      // Calls off or signed out: the thread just shows no call lines.
    }
  }

  onMounted(() => { void load() })
  watch(() => [scope().peer, scope().group], () => { calls.value = []; void load() })
  watch(() => call.phase.value, (p, was) => { if ((p === 'ended' || p === 'idle') && was && !['ended', 'idle', 'error'].includes(was)) setTimeout(() => void load(), 1500) })

  return { calls, reload: load }
}
