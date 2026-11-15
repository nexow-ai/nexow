// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount, type VueWrapper } from '@vue/test-utils'
import { useAuthViewport } from '~/composables/account/useAuthViewport'

const mounted: VueWrapper[] = []
const originalViewport = Object.getOwnPropertyDescriptor(window, 'visualViewport')

afterEach(() => {
  mounted.splice(0).forEach(wrapper => wrapper.unmount())
  if (originalViewport) Object.defineProperty(window, 'visualViewport', originalViewport)
  else Reflect.deleteProperty(window, 'visualViewport')
  vi.restoreAllMocks()
})

function fixture(viewport: (EventTarget & { height: number; offsetTop: number }) | null) {
  Object.defineProperty(window, 'visualViewport', { configurable: true, value: viewport })
  const open = ref(true)
  const wrapper = mount(defineComponent({
    setup() {
      const panel = ref<HTMLElement | null>(null)
      const { viewportStyle } = useAuthViewport(open, panel)
      return () => h('div', { role: 'dialog', style: viewportStyle.value }, [
        h('section', { ref: panel }, [h('input')])
      ])
    }
  }), { attachTo: document.body })
  mounted.push(wrapper)
  return { wrapper, open }
}

describe('auth visual viewport', () => {
  it('tracks keyboard height and Safari panning without moving the document', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 780, offsetTop: 0 })
    const { wrapper } = fixture(viewport)
    await nextTick()
    expect(wrapper.attributes('style')).toContain('--auth-viewport-height: 780px')

    viewport.height = 340
    viewport.offsetTop = 92
    viewport.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(wrapper.attributes('style')).toContain('--auth-viewport-height: 340px')
    expect(wrapper.attributes('style')).toContain('--auth-viewport-top: 92px')

    viewport.height = 780
    viewport.offsetTop = 0
    viewport.dispatchEvent(new Event('scroll'))
    await nextTick()
    expect(wrapper.attributes('style')).toContain('--auth-viewport-height: 780px')
    expect(wrapper.attributes('style')).toContain('--auth-viewport-top: 0px')
  })

  it('keeps the active field in the dialog scroller after keyboard resize', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 })
    const { wrapper } = fixture(viewport)
    const dialog = wrapper.element as HTMLElement
    const input = wrapper.find('input').element
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({ top: 24, bottom: 312 } as DOMRect)
    vi.spyOn(input, 'getBoundingClientRect').mockReturnValue({ top: 290, bottom: 338 } as DOMRect)
    input.focus()
    viewport.height = 340
    viewport.dispatchEvent(new Event('resize'))
    await vi.waitFor(() => expect(dialog.scrollTop).toBe(38))
    expect(document.documentElement.scrollTop).toBe(0)
  })

  it('uses the resized window where VisualViewport is unavailable', async () => {
    const { wrapper } = fixture(null)
    await nextTick()
    expect(wrapper.attributes('style')).toContain(`--auth-viewport-height: ${window.innerHeight}px`)
    expect(wrapper.attributes('style')).toContain('--auth-viewport-top: 0px')
  })

  it('ignores a closed modal and removes listeners on teardown', async () => {
    const viewport = Object.assign(new EventTarget(), { height: 800, offsetTop: 0 })
    const removed = vi.spyOn(viewport, 'removeEventListener')
    const { wrapper, open } = fixture(viewport)
    open.value = false
    await nextTick()
    viewport.height = 300
    viewport.dispatchEvent(new Event('resize'))
    await nextTick()
    expect(wrapper.attributes('style') ?? '').not.toContain('--auth-viewport-height')
    open.value = true
    await nextTick()
    expect(wrapper.attributes('style')).toContain('--auth-viewport-height: 300px')
    wrapper.unmount()
    mounted.pop()
    expect(removed.mock.calls.map(call => call[0])).toEqual(['resize', 'scroll'])
  })
})
