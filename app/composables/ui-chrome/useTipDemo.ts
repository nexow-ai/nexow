// The tip toast's "Try" walk-through: which tip's demo is playing and which step
// of it is on screen. TipDemo.vue (mounted once in AppWorkspace) renders it; the
// steps themselves live in ~/tips/demos.

import { TIP_DEMOS, tipDemoId } from '~/tips/demos'

export function useTipDemo() {
  /** The tip whose demo is playing (aliases already resolved), or null. */
  const tipId = useState<string | null>('nexow-tip-demo', () => null)
  const stepIndex = useState('nexow-tip-demo-step', () => 0)

  const steps = computed(() => (tipId.value ? TIP_DEMOS[tipId.value] ?? [] : []))
  const step = computed(() => steps.value[stepIndex.value] ?? null)
  const active = computed(() => tipId.value !== null)

  /** Play `id`'s demo. Returns false when that tip has none (no Try button). */
  function start(id: string): boolean {
    const demo = tipDemoId(id)
    if (!demo) return false
    stepIndex.value = 0
    tipId.value = demo
    return true
  }

  function next() {
    if (stepIndex.value >= steps.value.length - 1) close()
    else stepIndex.value += 1
  }

  function back() {
    if (stepIndex.value > 0) stepIndex.value -= 1
  }

  function close() {
    tipId.value = null
    stepIndex.value = 0
  }

  return { tipId, stepIndex, steps, step, active, start, next, back, close }
}
