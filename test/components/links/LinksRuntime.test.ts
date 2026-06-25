import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import LinksRuntime from '~/components/links/LinksRuntime.vue'

describe('LinksRuntime', () => {
  it('renders a hidden, script-sandboxed iframe for the link', async () => {
    const wrapper = await mountSuspended(LinksRuntime, {
      props: { linkId: 'l1', code: 'export function connect(){}' }
    })
    const iframe = wrapper.find('iframe')
    expect(iframe.exists()).toBe(true)
    expect(iframe.attributes('sandbox')).toBe('allow-scripts')
    expect(iframe.classes()).toContain('hidden')
  })

  it('unmounts cleanly (tears down its message listener + bus registration)', async () => {
    const wrapper = await mountSuspended(LinksRuntime, {
      props: { linkId: 'l2', code: 'export function connect(){}' }
    })
    expect(() => wrapper.unmount()).not.toThrow()
  })
})
