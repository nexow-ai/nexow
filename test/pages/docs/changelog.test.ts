import { mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it } from 'vitest'
import ChangelogPage from '~/pages/docs/changelog.vue'

describe('docs/changelog page', () => {
  it('renders changelog content and docs/app links', async () => {
    const wrapper = await mountSuspended(ChangelogPage)
    const text = wrapper.text()

    expect(text).toContain('Changelog')
    expect(text).toContain('Product updates')
    expect(wrapper.find('a[href="/docs"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/"]').exists()).toBe(true)
    expect(text).toContain('Open app')
  })
})
