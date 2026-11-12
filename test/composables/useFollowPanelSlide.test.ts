import { afterEach, describe, expect, it, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { defineComponent, h, nextTick, ref } from 'vue'
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { usePanelBehavior } from '~/composables/ui-chrome/usePanelBehavior'
import { PANEL_SLIDE_MS, useFollowPanelSlide } from '~/composables/ui-chrome/useFollowPanelSlide'

// Chrome standing against the panels' border (toolbar tray, dock) moves WITH a panel's
// slide: its new left/top lands at once with the CSS transition held off, and a
// compositor `translate` animation carries it from the old spot — instead of a
// main-thread left/top transition that stalled behind the open and arrived late.

/** A fake positioned element: its rect moves from `before` to `after` once the DOM
 *  has been patched (the post-flush read), and it records what is animated. */
function fakeEl(before: number, after: number) {
  const el = document.createElement('div')
  let calls = 0
  el.getBoundingClientRect = () => {
    const left = calls++ === 0 ? before : after
    return { left, top: 100, right: left + 24, bottom: 200, width: 24, height: 100, x: left, y: 100, toJSON: () => ({}) } as DOMRect
  }
  const animate = vi.fn(() => ({ id: '', cancel: vi.fn() }) as unknown as Animation)
  el.animate = animate as unknown as HTMLElement['animate']
  el.getAnimations = () => []
  return { el, animate }
}

async function mountFollower(el: HTMLElement, canFollow = () => true) {
  const Harness = defineComponent({
    setup() {
      useFollowPanelSlide(ref(el), canFollow)
      return () => h('div')
    }
  })
  return mountSuspended(Harness)
}

afterEach(() => {
  const { setPanelOpen } = usePanelBehavior()
  for (const a of PANEL_ACTIONS) setPanelOpen(a.id, false)
  useState('nexow-panels-resizing').value = false
})

describe('useFollowPanelSlide', () => {
  it('rides a panel open from its old spot on the panel\'s curve, transition held off', async () => {
    const { el, animate } = fakeEl(1376, 956)
    await mountFollower(el)

    usePanelBehavior().setPanelOpen('library', true)
    await nextTick()
    await nextTick()

    expect(animate).toHaveBeenCalledTimes(1)
    expect(animate).toHaveBeenCalledWith(
      [{ translate: '420px 0px' }, { translate: '0px 0px' }],
      { duration: PANEL_SLIDE_MS, easing: 'ease-out' }
    )
    // The jump to the new left must not ALSO glide on the CSS transition…
    expect(el.style.getPropertyValue('transition')).toBe('none')
    // …and the transition comes back on the next frame.
    await new Promise(r => setTimeout(r, 50))
    expect(el.style.getPropertyValue('transition')).toBe('')
  })

  it('eases in when a panel closes', async () => {
    usePanelBehavior().setPanelOpen('library', true)
    await nextTick()
    const { el, animate } = fakeEl(956, 1376)
    await mountFollower(el)

    usePanelBehavior().setPanelOpen('library', false)
    await nextTick()
    await nextTick()
    expect(animate).toHaveBeenCalledWith(
      [{ translate: '-420px 0px' }, { translate: '0px 0px' }],
      { duration: PANEL_SLIDE_MS, easing: 'ease-in' }
    )
  })

  it('stays out of the way when it cannot follow, or while a panel edge is dragged', async () => {
    const hidden = fakeEl(1376, 956)
    await mountFollower(hidden.el, () => false)
    usePanelBehavior().setPanelOpen('library', true)
    await nextTick()
    await nextTick()
    expect(hidden.animate).not.toHaveBeenCalled()
    expect(hidden.el.style.getPropertyValue('transition')).toBe('')

    const resizing = fakeEl(956, 900)
    await mountFollower(resizing.el)
    useState('nexow-panels-resizing').value = true
    usePanelBehavior().setWidth('library', 476)
    await nextTick()
    await nextTick()
    expect(resizing.animate).not.toHaveBeenCalled()
  })
})
