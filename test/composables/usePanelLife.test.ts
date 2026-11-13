import { describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, ref } from 'vue'
import PanelScope from '~/components/ui/PanelScope.vue'
import { onPanelActivated, usePanelSettled } from '~/composables/ui-chrome/usePanelLife'

// A side panel's data loads hang off the stack's settled/activated flags (handed down
// by UiPanelScope), so a panel the stack warms in the background fetches nothing until
// someone opens it. Outside a stack both helpers fall back to what they replace.

function probe(load: () => void, fallbackOpen = ref(false)) {
  let settled!: ReturnType<typeof usePanelSettled>
  const Body = defineComponent({
    setup() {
      onPanelActivated(load)
      settled = usePanelSettled(fallbackOpen)
      return () => h('div')
    }
  })
  return { Body, settled: () => settled.value }
}

describe('usePanelLife', () => {
  it('holds a panel body\'s load until the panel has been shown, then runs it once', async () => {
    const load = vi.fn()
    const { Body, settled } = probe(load)
    const state = ref({ settled: false, activated: false })
    const Harness = defineComponent({
      setup: () => () => h(PanelScope, state.value, () => h(Body))
    })
    await mountSuspended(Harness)
    expect(load).not.toHaveBeenCalled()
    expect(settled()).toBe(false)

    state.value = { settled: true, activated: true }
    await nextTick()
    expect(load).toHaveBeenCalledTimes(1)
    expect(settled()).toBe(true)

    // Closing and reopening is not a second first-open.
    state.value = { settled: false, activated: true }
    await nextTick()
    state.value = { settled: true, activated: true }
    await nextTick()
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('runs at mount when the panel has already been shown', async () => {
    const load = vi.fn()
    const { Body } = probe(load)
    const Harness = defineComponent({
      setup: () => () => h(PanelScope, { settled: true, activated: true }, () => h(Body))
    })
    await mountSuspended(Harness)
    expect(load).toHaveBeenCalledTimes(1)
  })

  it('falls back to onMounted and the panel\'s own open ref outside a stack', async () => {
    const load = vi.fn()
    const open = ref(false)
    const { Body, settled } = probe(load, open)
    await mountSuspended(Body)
    expect(load).toHaveBeenCalledTimes(1)
    expect(settled()).toBe(false)
    open.value = true
    expect(settled()).toBe(true)
  })
})
