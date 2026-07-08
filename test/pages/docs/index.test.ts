import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import DocsIndexPage from '~/pages/docs/index.vue'

describe('docs index page', () => {
  it('renders links to all public docs pages', async () => {
    const wrapper = await mountSuspended(DocsIndexPage)
    const text = wrapper.text()

    expect(text).toContain('Nexow docs')
    expect(wrapper.find('a[href="/"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/docs/privacy"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/docs/changelog"]').exists()).toBe(true)
    expect(text).toContain('Privacy policy')
    expect(text).toContain('Changelog')
  })
})
