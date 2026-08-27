// The shared search box used by the public community surfaces. It owns no state:
// every keystroke, the clear button, focus and Enter are all reported upward. The
// contract worth pinning is that the clear affordance only exists when there is
// something to clear, and that Enter means "search now" rather than "submit the
// surrounding form".

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import CommunityPublicSearchInput from '~/components/community/CommunityPublicSearchInput.vue'

const mount = (
  modelValue: string,
  extra: Record<string, unknown> = {},
  options: Record<string, unknown> = {}
): Promise<VueWrapper> =>
  mountSuspended(CommunityPublicSearchInput, {
    props: {
      modelValue,
      placeholder: 'Search people by name or @handle',
      clearLabel: 'Clear search',
      ...extra
    },
    ...options
  }) as unknown as Promise<VueWrapper>

describe('CommunityPublicSearchInput', () => {
  it('shows the caller-supplied placeholder and current value', async () => {
    const wrapper = await mount('ada')
    const input = wrapper.find('input')
    expect(input.attributes('placeholder')).toBe('Search people by name or @handle')
    expect((input.element as HTMLInputElement).value).toBe('ada')
  })

  it('reports every keystroke upward as a string', async () => {
    const wrapper = await mount('')
    await wrapper.find('input').setValue('lovelace')
    expect(wrapper.emitted('update:modelValue')).toEqual([['lovelace']])
  })

  it('hides the clear button until there is something to clear', async () => {
    const wrapper = await mount('')
    expect(wrapper.find('button[aria-label="Clear search"]').exists()).toBe(false)
    await wrapper.setProps({ modelValue: 'ada' })
    expect(wrapper.find('button[aria-label="Clear search"]').exists()).toBe(true)
  })

  it('emits clear rather than blanking the field itself', async () => {
    const wrapper = await mount('ada')
    await wrapper.find('button[aria-label="Clear search"]').trigger('click')
    expect(wrapper.emitted('clear')).toHaveLength(1)
    // Controlled input: the value only changes when the parent says so.
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('ada')
    expect(wrapper.emitted('update:modelValue')).toBeUndefined()
  })

  it('announces focus so the owning popover can open', async () => {
    const wrapper = await mount('')
    await wrapper.find('input').trigger('focus')
    expect(wrapper.emitted('focus')).toHaveLength(1)
  })

  it('turns Enter into a submit and stops the browser default', async () => {
    const wrapper = await mount('ada')
    const event = new KeyboardEvent('keydown', { key: 'Enter', cancelable: true, bubbles: true })
    wrapper.find('input').element.dispatchEvent(event)
    expect(wrapper.emitted('submit')).toHaveLength(1)
    expect(event.defaultPrevented).toBe(true)
  })

  it('shows the busy state only while the caller says it is loading', async () => {
    const idle = await mount('ada')
    expect(idle.find('.animate-spin').exists()).toBe(false)
    const busy = await mount('ada', { loading: true })
    expect(busy.find('.animate-spin').exists()).toBe(true)
  })

  // The feed's empty state sends the viewer here from across the page, so the
  // field has to hand the caret over on request.
  it('focuses its input when the host asks', async () => {
    // Attached to the document: focus() is a no-op on a detached tree.
    const wrapper = await mount('', {}, { attachTo: document.body })
    const input = wrapper.find('input').element as HTMLInputElement

    ;(wrapper.vm as unknown as { focus: () => void }).focus()

    expect(document.activeElement).toBe(input)
  })

  it('lets the host size the field', async () => {
    const wrapper = await mount('', { inputClass: 'w-40' })
    expect(wrapper.html()).toContain('w-40')
  })
})
