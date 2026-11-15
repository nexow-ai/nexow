import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h, nextTick, ref } from 'vue'
import { mount } from '@vue/test-utils'
import { useAppFullscreenSurface } from '~/composables/ui-chrome/useAppFullscreenSurface'

const cleanups: (() => void)[] = []
afterEach(() => { while (cleanups.length) cleanups.pop()!() })
describe('app fullscreen surface', () => {
  it('escapes a zoomed/clipped canvas without moving the live iframe and restores exact styles', async () => {
    const parent = document.createElement('div')
    parent.style.setProperty('transform', 'scale(0.5)', 'important')
    parent.style.setProperty('overflow-x', 'auto')
    parent.style.setProperty('transition-property', 'transform', 'important')
    document.body.append(parent)
    const active = ref(false)
    const wrapper = mount(defineComponent({ setup() {
      const el = ref<HTMLElement | null>(null)
      useAppFullscreenSurface(el, active, () => { active.value = false })
      return () => h('div', { ref: el }, h('iframe'))
    } }), { attachTo: parent })
    cleanups.push(() => { wrapper.unmount(); parent.remove() })
    const frame = wrapper.find('iframe').element
    active.value = true; await nextTick()
    expect(getComputedStyle(parent).transform).toBe('none')
    expect(getComputedStyle(parent).overflowX).toBe('visible')
    expect(getComputedStyle(parent).transitionProperty).toBe('none')
    expect(wrapper.find('iframe').element).toBe(frame)
    const escape = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true })
    escape.preventDefault() // app-wide deselect shortcut runs before window
    window.dispatchEvent(escape)
    await nextTick()
    expect(active.value).toBe(false)
    expect(parent.style.transform).toBe('scale(0.5)')
    expect(parent.style.getPropertyPriority('transform')).toBe('important')
    expect(parent.style.overflowX).toBe('auto')
    expect(parent.style.transitionProperty).toBe('transform')
    expect(parent.style.getPropertyPriority('transition-property')).toBe('important')
    expect(wrapper.find('iframe').element).toBe(frame)
  })
  it('restores on unmount and respects a deliberate intervening style change', async () => {
    const parent = document.createElement('div'); parent.style.transform = 'scale(2)'; document.body.append(parent)
    const wrapper = mount(defineComponent({ setup() {
      const el = ref<HTMLElement | null>(null)
      useAppFullscreenSurface(el, ref(true), () => {})
      return () => h('div', { ref: el })
    } }), { attachTo: parent })
    cleanups.push(() => parent.remove())
    await nextTick()
    expect(getComputedStyle(parent).transform).toBe('none')
    parent.style.transform = 'scale(3)'
    expect(getComputedStyle(parent).transform).toBe('none')
    wrapper.unmount()
    expect(parent.style.transform).toBe('scale(3)')
  })
  it('transfers one ancestor lease to a different fullscreen widget before reading its styles', async () => {
    const parent = document.createElement('div'); parent.style.transform = 'scale(0.5)'; document.body.append(parent)
    const first = ref(false), second = ref(true)
    const wrapper = mount(defineComponent({ setup() {
      const a = ref<HTMLElement | null>(null), b = ref<HTMLElement | null>(null)
      useAppFullscreenSurface(a, first, () => {})
      useAppFullscreenSurface(b, second, () => {})
      return () => h('div', [h('div', { ref: a }), h('div', { ref: b })])
    } }), { attachTo: parent })
    cleanups.push(() => { wrapper.unmount(); parent.remove() })
    await nextTick()
    expect(getComputedStyle(parent).transform).toBe('none')
    first.value = true; second.value = false
    await nextTick()
    expect(getComputedStyle(parent).transform).toBe('none')
    first.value = false; await nextTick()
    expect(parent.style.transform).toBe('scale(0.5)')
    expect(parent.hasAttribute('data-nexow-fullscreen-lease')).toBe(false)
  })
})
