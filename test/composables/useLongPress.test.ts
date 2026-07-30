// @vitest-environment happy-dom
// Plain Vue, no Nuxt: the composable imports everything it uses from `vue`, so
// booting the (very slow) nuxt environment here would buy nothing but flake.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { defineComponent, h } from 'vue'
import { mount } from '@vue/test-utils'
import { useLongPress } from '~/composables/ui-chrome/useLongPress'

// useLongPress registers onBeforeUnmount, so it has to run inside a setup.
function mountPress(opts: Parameters<typeof useLongPress>[1] = {}) {
  const open = vi.fn()
  let api!: ReturnType<typeof useLongPress>
  const wrapper = mount(defineComponent({
    setup() {
      api = useLongPress(open, opts)
      return () => h('div')
    }
  }))
  return { wrapper, api: () => api, open }
}

function down(extra: Partial<PointerEvent> = {}): PointerEvent {
  return { pointerType: 'touch', clientX: 100, clientY: 200, ...extra } as PointerEvent
}

function move(clientX: number, clientY: number) {
  window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX, clientY }))
}

describe('useLongPress', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('opens at the press coordinates once the finger has held still', () => {
    const { api, open } = mountPress()
    api().start(down())
    expect(api().pressing.value).toBe(true)
    expect(open).not.toHaveBeenCalled()

    vi.advanceTimersByTime(480)
    expect(open).toHaveBeenCalledWith(100, 200)
    expect(api().pressing.value).toBe(false)
  })

  it('stands the armed gesture down before opening', () => {
    const onTakeOver = vi.fn()
    const { api, open } = mountPress({ onTakeOver })
    api().start(down())
    vi.advanceTimersByTime(480)

    expect(onTakeOver).toHaveBeenCalled()
    // Order matters: the drag has to be cancelled before the menu appears, or its
    // full-screen pointer shield covers the menu it just opened.
    expect(onTakeOver.mock.invocationCallOrder[0]!).toBeLessThan(open.mock.invocationCallOrder[0]!)
  })

  it('a drag is not a press — movement past the tolerance cancels it', () => {
    const { api, open } = mountPress()
    api().start(down())
    move(100, 240) // 40px down: this is someone dragging the box
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
    expect(api().pressing.value).toBe(false)
  })

  it('tolerates the wobble of a resting finger', () => {
    const { api, open } = mountPress()
    api().start(down())
    move(104, 203)
    vi.advanceTimersByTime(480)
    expect(open).toHaveBeenCalledOnce()
  })

  it('scrolling the stack never sprouts a menu', () => {
    const { api, open } = mountPress()
    api().start(down())
    // The scroller consumed the gesture — no pointermove reaches us, just scroll.
    window.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })

  it('lifting early cancels', () => {
    const { api, open } = mountPress()
    api().start(down())
    window.dispatchEvent(new Event('pointerup'))
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })

  it('ignores a mouse and a pen — both already have a right-click', () => {
    const { api, open } = mountPress()
    api().start(down({ pointerType: 'mouse' }))
    api().start(down({ pointerType: 'pen' }))
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
    expect(api().pressing.value).toBe(false)
  })

  it('does not arm when disabled', () => {
    const { api, open } = mountPress({ disabled: () => true })
    api().start(down())
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })

  it('re-arming replaces the pending press rather than stacking one', () => {
    const { api, open } = mountPress()
    api().start(down())
    vi.advanceTimersByTime(300)
    api().start(down({ clientX: 10, clientY: 20 }))
    vi.advanceTimersByTime(300) // 600ms since the first press, 300 since the second
    expect(open).not.toHaveBeenCalled()
    vi.advanceTimersByTime(200)
    expect(open).toHaveBeenCalledExactlyOnceWith(10, 20)
  })

  it('drops its window listeners when the host unmounts', () => {
    const { wrapper, api, open } = mountPress()
    api().start(down())
    wrapper.unmount()
    vi.advanceTimersByTime(1000)
    expect(open).not.toHaveBeenCalled()
  })
})
