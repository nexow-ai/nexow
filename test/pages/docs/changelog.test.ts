import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { describe, expect, it, vi } from 'vitest'
import ChangelogPage from '~/pages/docs/changelog.vue'
import type { ChangelogPage as ChangelogSlice } from '~/utils/parseChangelog'

const firstSlice: ChangelogSlice = {
  markdown: '# Changelog\n\n## [0.21.0](https://example.test) (2026-09-22)\n\n### Features\n\n* **boot:** hold the splash until the first screen has painted',
  offset: 0,
  limit: 1,
  total: 2,
  hasMore: true
}

const olderSlice: ChangelogSlice = {
  markdown: '## [0.20.0](https://example.test) (2026-09-17)\n\n### Bug Fixes\n\n* **starter:** ask BitMEX for what it still lists',
  offset: 1,
  limit: 1,
  total: 2,
  hasMore: false
}

const fetchMock = vi.hoisted(() => vi.fn(async (_url: string, opts?: { query?: { offset?: number } }) => {
  return (opts?.query?.offset ?? 0) > 0 ? olderSlice : firstSlice
}))

mockNuxtImport('$fetch', () => fetchMock)

describe('docs/changelog page', () => {
  it('renders changelog content and docs/app links', async () => {
    const wrapper = await mountSuspended(ChangelogPage)
    const text = wrapper.text()

    expect(text).toContain('Changelog')
    expect(text).toContain('Product updates')
    expect(wrapper.find('a[href="/docs"]').exists()).toBe(true)
    expect(wrapper.find('a[href="/"]').exists()).toBe(true)
    expect(text).toContain('Open app')
    expect(text).toContain('hold the splash')
    expect(text).toContain('Older releases')
    expect(text).not.toContain('ask BitMEX')
  })

  it('loads older releases on demand', async () => {
    const wrapper = await mountSuspended(ChangelogPage)
    await wrapper.get('button').trigger('click')
    await Promise.resolve()
    await wrapper.vm.$nextTick()
    expect(wrapper.text()).toContain('ask BitMEX')
    expect(wrapper.text()).not.toContain('Older releases')
  })
})
