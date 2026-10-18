// The cloud-hydration failure surface. A raw slug from the replicator
// ("cloud hydration failed") must not be the sentence on screen; a message
// written for a person still is. Retry hands back to the auth plugin.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import BootError from '~/components/account/BootError.vue'
import { __resetAppBoot, setBootRetry, setBootState } from '~/composables/account/useAppBoot'

const mount = () => mountSuspended(BootError)

describe('AccountBootError', () => {
  beforeEach(() => {
    __resetAppBoot()
  })

  it('shows the friendly copy and hides an internal hydration slug', async () => {
    setBootState('error', 'cloud hydration failed')
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Signal lost')
    expect(wrapper.text()).toContain('Could not load your workspace')
    expect(wrapper.text()).toContain('Nexow could not reach the cloud')
    expect(wrapper.text()).not.toContain('cloud hydration failed')
    expect(wrapper.find('svg.boot-art').exists()).toBe(true)
  })

  it('surfaces a human sentence from the boot', async () => {
    const msg = 'Could not read this account\'s storage settings. Retry once you are back online.'
    setBootState('error', msg)
    const wrapper = await mount()
    expect(wrapper.text()).toContain(msg)
  })

  it('retries the boot from the button', async () => {
    const retry = vi.fn()
    setBootRetry(retry)
    setBootState('error', 'cloud hydration failed')
    const wrapper = await mount()
    await wrapper.get('button').trigger('click')
    expect(retry).toHaveBeenCalledOnce()
  })
})
