// Community → Notifications: everything that reaches you that is not a conversation,
// behind ONE labelled row — activity, requests, notices, saved links. (They were two
// levels of icon tabs inside the old Inbox hub.)

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ActivityTab from '~/components/community/ActivityTab.vue'

const invites = vi.hoisted(() => ({ ids: [] as string[], loadIncoming: vi.fn(async () => {}) }))
const requests = vi.hoisted(() => ({ incoming: 0 }))
const account = vi.hoisted(() => ({ clear: vi.fn() }))
const sectionRequest = ref<{ section: string, nonce: number } | null>(null)

mockNuxtImport('useCommunityNotifications', () => () => ({ items: ref([]) }))
mockNuxtImport('useConnectionRequests', () => () => ({ incomingCount: ref(requests.incoming) }))
mockNuxtImport('useConnectionRequestsLive', () => () => {})
mockNuxtImport('useWidgetShareInvites', () => () => ({
  incomingIds: ref(invites.ids),
  unseenCount: ref(invites.ids.length),
  arrival: ref(null),
  loadIncoming: invites.loadIncoming
}))
mockNuxtImport('useAccount', () => () => ({
  inboxSectionRequest: sectionRequest,
  clearInboxSectionRequest: account.clear
}))

const STUBS = {
  CommunityYouInbox: true,
  CommunityConnectionRequests: true,
  CommunitySavedLinksGrid: true,
  CollabWidgetDataInbox: true,
  ShareWidgetInviteNotification: true,
  AccountNoticesTab: true
}

const mount = () => mountSuspended(ActivityTab, { global: { stubs: STUBS } })
type Wrapper = Awaited<ReturnType<typeof mount>>
const row = (w: Wrapper) => w.findComponent({ name: 'UiSegmentedControl' })
const items = (w: Wrapper) => row(w).props('items') as Array<{ value: string, label: string, chip?: { show: boolean, text?: number } }>

beforeEach(() => {
  invites.ids.splice(0)
  requests.incoming = 0
  sectionRequest.value = null
  vi.clearAllMocks()
})

describe('CommunityActivityTab', () => {
  it('is one row of four named sections, opening on the activity', async () => {
    const wrapper = await mount()

    expect(wrapper.findAllComponents({ name: 'UiSegmentedControl' })).toHaveLength(1)
    expect(items(wrapper).map(i => [i.value, i.label])).toEqual([
      ['activity', 'Activity'],
      ['requests', 'Requests'],
      ['notices', 'Notices'],
      ['saved', 'Saved']
    ])
    expect(wrapper.findComponent({ name: 'CommunityYouInbox' }).exists()).toBe(true)
  })

  it.each([
    ['requests', 'CommunityConnectionRequests'],
    ['notices', 'AccountNoticesTab'],
    ['saved', 'CommunitySavedLinksGrid']
  ])('shows %s', async (section, component) => {
    const wrapper = await mount()
    row(wrapper).vm.$emit('update:modelValue', section)
    await wrapper.vm.$nextTick()

    expect(wrapper.findComponent({ name: component }).exists()).toBe(true)
    expect(wrapper.findComponent({ name: 'CommunityYouInbox' }).exists()).toBe(false)
  })

  it('leads the activity with the pending widget invitations, re-read on open', async () => {
    invites.ids.push('s1', 's2')
    const wrapper = await mount()

    // Unseen invitations light the Activity section.
    expect(items(wrapper).find(i => i.value === 'activity')!.chip!.show).toBe(true)
    expect(invites.loadIncoming).toHaveBeenCalled()
    const rows = wrapper.findAllComponents({ name: 'ShareWidgetInviteNotification' })
    expect(rows.map(r => r.props('shareId'))).toEqual(['s1', 's2'])
  })

  it('counts the requests waiting for an answer', async () => {
    requests.incoming = 3
    const wrapper = await mount()

    expect(items(wrapper).find(i => i.value === 'requests')!.chip).toEqual({ show: true, text: 3 })
  })

  // A notification row or a deep link (`?account=notices`) points at a section.
  it.each([
    ['inbox', 'CommunityYouInbox'],
    ['requests', 'CommunityConnectionRequests'],
    ['notices', 'AccountNoticesTab'],
    ['saved', 'CommunitySavedLinksGrid']
  ])('honours a request for "%s", once', async (section, component) => {
    sectionRequest.value = { section, nonce: 1 }
    const wrapper = await mount()

    expect(wrapper.findComponent({ name: component }).exists()).toBe(true)
    expect(account.clear).toHaveBeenCalled()
  })
})
