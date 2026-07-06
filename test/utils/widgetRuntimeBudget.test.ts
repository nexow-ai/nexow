// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest'
import { effectScope, nextTick, ref, type ComputedRef } from 'vue'
import {
  useWidgetRuntimeBudget,
  resetWidgetRuntimeBudget,
  widgetRuntimeLiveCount
} from '~/composables/widgets/useWidgetRuntimeBudget'

// Mount a widget in its own effect scope so onScopeDispose fires on scope.stop(),
// mirroring a component unmount.
function mountWidget(id: string, active: { value: boolean }) {
  const scope = effectScope()
  let live!: ComputedRef<boolean>
  scope.run(() => {
    live = useWidgetRuntimeBudget(() => id, active as never)
  })
  return { scope, live }
}

beforeEach(() => resetWidgetRuntimeBudget())

describe('useWidgetRuntimeBudget', () => {
  it('grants a live slot to an active widget and withholds it from an inactive one', () => {
    const a = mountWidget('a', ref(true))
    const b = mountWidget('b', ref(false))
    expect(a.live.value).toBe(true)
    expect(b.live.value).toBe(false)
    a.scope.stop()
    b.scope.stop()
  })

  it('reacts to the active flag toggling', async () => {
    const active = ref(false)
    const w = mountWidget('w', active)
    expect(w.live.value).toBe(false)

    active.value = true
    await nextTick()
    expect(w.live.value).toBe(true)

    active.value = false
    await nextTick()
    expect(w.live.value).toBe(false)
    w.scope.stop()
  })

  it('releases the slot when the widget unmounts', () => {
    const w = mountWidget('w', ref(true))
    expect(widgetRuntimeLiveCount()).toBe(1)
    w.scope.stop()
    expect(widgetRuntimeLiveCount()).toBe(0)
  })

  it('caps concurrent live runtimes and keeps the most-recently-activated', () => {
    const widgets = Array.from({ length: 45 }, (_, i) => mountWidget(`w${i}`, ref(true)))
    // 45 want to be live; the cap holds it to 40.
    expect(widgetRuntimeLiveCount()).toBe(40)
    // The last-activated survive; the earliest are dropped to the placeholder.
    expect(widgets[44]!.live.value).toBe(true)
    expect(widgets[0]!.live.value).toBe(false)
    widgets.forEach((w) => w.scope.stop())
  })
})
