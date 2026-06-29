import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LockCloseButton from '~/components/ui/LockCloseButton.vue'

describe('LockCloseButton', () => {
  it('renders the close (x) button and emits close on click when unlocked and closable', async () => {
    const wrapper = await mountSuspended(LockCloseButton, {
      props: { locked: false, closable: true },
    })

    const button = wrapper.find('button')
    expect(button.exists()).toBe(true)
    // The close button carries the configurable close label.
    expect(button.attributes('aria-label')).toBe('Close')

    await button.trigger('click')
    expect(wrapper.emitted().close).toBeTruthy()
    expect(wrapper.emitted().unlock).toBeFalsy()
  })

  it('renders the lock button and emits unlock on click when locked', async () => {
    const wrapper = await mountSuspended(LockCloseButton, {
      props: { locked: true },
    })

    const button = wrapper.find('button')
    expect(button.exists()).toBe(true)
    expect(button.attributes('aria-label')).toBe('Unlock')

    await button.trigger('click')
    expect(wrapper.emitted().unlock).toBeTruthy()
    expect(wrapper.emitted().close).toBeFalsy()
  })

  it('renders neither button when unlocked and not closable', async () => {
    const wrapper = await mountSuspended(LockCloseButton, {
      props: { locked: false, closable: false },
    })

    expect(wrapper.find('button').exists()).toBe(false)
  })
})
