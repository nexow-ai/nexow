// Account → Inbox: the owner-only surfaces that used to live inside Profile
// (answerable notifications, connection requests, saved links), now grouped as
// subtabs of their own tab. This only tests the routing — the subtab bodies
// each have their own test file.

import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount } from '@vue/test-utils'
import InboxTab from '~/components/account/InboxTab.vue'
import { useAccount } from '~/composables/ui-chrome/useAccount'

enableAutoUnmount(afterEach)

const { authMock } = vi.hoisted(() => ({
  authMock: {
    isAuthenticated: { value: true },
    userId: { value: 'uid-1' as string | null },
    profile: { value: { id: 'uid-1', username: 'ada' } as Record<string, unknown> | null }
  }
}))

function chain() {
  const result = () => Promise.resolve({ data: [], error: null })
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => result().then(...args)
  }
  return links
}

const client = {
  from: vi.fn(() => ({ select: () => chain() })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => authMock)

const STUBS = {
  CommunityYouInbox: true,
  CommunityConnectionRequests: true,
  CommunitySavedLinksGrid: true
}

const mount = () => mountSuspended(InboxTab, { global: { stubs: STUBS } })

const tabs = (w: Awaited<ReturnType<typeof mount>>) => w.findComponent({ name: 'UiSegmentedControl' })

beforeEach(() => {
  authMock.isAuthenticated.value = true
  authMock.userId.value = 'uid-1'
  vi.clearAllMocks()
})

describe('AccountInboxTab', () => {
  it('opens on the answer inbox', async () => {
    const wrapper = await mount()

    expect(tabs(wrapper).props('modelValue')).toBe('inbox')
    expect(wrapper.findComponent({ name: 'CommunityYouInbox' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CommunityConnectionRequests' }).exists()).toBe(false)
    expect(wrapper.findComponent({ name: 'CommunitySavedLinksGrid' }).exists()).toBe(false)
  })

  it('switches to Requests and Saved', async () => {
    const wrapper = await mount()

    tabs(wrapper).vm.$emit('update:modelValue', 'requests')
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent({ name: 'CommunityConnectionRequests' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CommunityYouInbox' }).exists()).toBe(false)

    tabs(wrapper).vm.$emit('update:modelValue', 'saved')
    await wrapper.vm.$nextTick()
    expect(wrapper.findComponent({ name: 'CommunitySavedLinksGrid' }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CommunityConnectionRequests' }).exists()).toBe(false)
  })

  it('honours an inbox section request from outside (e.g. a notification row) and clears it', async () => {
    const { openInboxSection, inboxSectionRequest } = useAccount()
    openInboxSection('requests')

    const wrapper = await mount()

    expect(tabs(wrapper).props('modelValue')).toBe('requests')
    expect(wrapper.findComponent({ name: 'CommunityConnectionRequests' }).exists()).toBe(true)
    expect(inboxSectionRequest.value).toBeNull()
  })
})
