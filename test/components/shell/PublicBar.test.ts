// The one bar of a public page (the community's feed, a profile). It replaced the
// app shell's navigation column: a public page is a way into the app, not a second
// app, so the bar names the page, offers its sibling views and leads to Nexow.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import PublicBar from '~/components/shell/PublicBar.vue'

const session = vi.hoisted(() => ({ authed: false, openAuth: vi.fn() }))
const authed = ref(false)
mockNuxtImport('useAuth', () => () => ({ isAuthenticated: authed }))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: session.openAuth }))

beforeEach(() => {
  authed.value = false
  vi.clearAllMocks()
})

const sections = [
  { to: '/community', label: 'Explore', icon: 'i-lucide-compass' },
  { to: '/community/feed', label: 'Home', icon: 'i-lucide-house' }
]

describe('ShellPublicBar', () => {
  it('names the page as its heading and leads to the app', async () => {
    const wrapper = await mountSuspended(PublicBar, { props: { title: 'Community' }, route: '/community' })

    expect(wrapper.find('h1').text()).toBe('Community')
    expect(wrapper.find('[data-public-bar-open]').attributes('href')).toBe('/')
    expect(wrapper.find('[data-public-bar-open]').attributes('aria-label')).toBe('Open Nexow')
  })

  it('offers sign-up to a signed-out visitor, by name', async () => {
    const wrapper = await mountSuspended(PublicBar, { props: { title: 'Community' }, route: '/community' })

    const signup = wrapper.find('[data-public-bar-signup]')
    expect(signup.text()).toContain('Sign up')
    await signup.trigger('click')
    expect(session.openAuth).toHaveBeenCalledWith('email')
  })

  it('offers only the way back into the app to someone signed in', async () => {
    authed.value = true
    const wrapper = await mountSuspended(PublicBar, { props: { title: 'Community' }, route: '/community' })

    expect(wrapper.find('[data-public-bar-signup]').exists()).toBe(false)
    expect(wrapper.find('[data-public-bar-open]').exists()).toBe(true)
  })

  it('lists the sibling views as links and marks the current one', async () => {
    const wrapper = await mountSuspended(PublicBar, {
      props: { title: 'Community', sections, sectionsLabel: 'Community views' },
      route: '/community/feed'
    })

    const nav = wrapper.find('[data-public-bar-sections]')
    expect(nav.attributes('aria-label')).toBe('Community views')
    const links = nav.findAll('a')
    expect(links.map(a => [a.text(), a.attributes('href'), a.attributes('aria-current')])).toEqual([
      ['Explore', '/community', undefined],
      ['Home', '/community/feed', 'page']
    ])
  })

  it('has no sections and no back button unless the page gives them', async () => {
    const wrapper = await mountSuspended(PublicBar, { props: { title: 'Ada' }, route: '/ada' })

    expect(wrapper.find('[data-public-bar-sections]').exists()).toBe(false)
    expect(wrapper.find('[data-public-bar-back]').exists()).toBe(false)
  })

  it('leads back to the parent page when there is one', async () => {
    const wrapper = await mountSuspended(PublicBar, {
      props: { title: 'Ada', back: { to: '/community', label: 'Community' } },
      route: '/ada'
    })

    const back = wrapper.find('[data-public-bar-back]')
    expect(back.attributes('href')).toBe('/community')
    expect(back.attributes('aria-label')).toBe('Community')
  })
})
