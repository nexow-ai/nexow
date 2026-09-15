// Account → Contacts: the owner's address book. The promise this suite holds
// it to is the per-row Message button — it must open the dock Messages popup
// on the contact's thread, not navigate away or only drop a menu item.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, computed } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ContactsTab from '~/components/account/ContactsTab.vue'
import type { RelationPerson } from '~/composables/community/useCommunityFriends'

const { openMessagesWith } = vi.hoisted(() => ({
  openMessagesWith: vi.fn()
}))

const friends = ref<RelationPerson[]>([])
const loading = ref(false)

function person(over: Partial<RelationPerson> = {}): RelationPerson {
  return {
    id: 'p1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    followedByViewer: true,
    followsViewer: true,
    ...over
  }
}

mockNuxtImport('useAuth', () => () => ({
  profile: ref({ username: 'viewer', display_name: 'Viewer' }),
  loadProfile: vi.fn(async () => {})
}))
mockNuxtImport('useCommunityFriends', () => () => ({
  friends,
  loading,
  loadFriends: vi.fn(async () => {}),
  removeFriend: vi.fn(async () => ({}))
}))
mockNuxtImport('useFriendTags', () => () => ({
  loading: ref(false),
  usedTags: computed(() => [] as string[]),
  countsByTag: computed(() => ({} as Record<string, number>)),
  friendIdsWithTag: () => [] as string[],
  tagsFor: () => [] as string[],
  ensureLoaded: vi.fn(async () => {}),
  startRealtime: vi.fn(),
  stopRealtime: vi.fn()
}))
mockNuxtImport('useCommunityPeople', () => () => ({
  query: ref(''),
  results: ref([]),
  search: vi.fn(async () => {})
}))
mockNuxtImport('useMessagesPopup', () => () => ({
  openMessagesWith
}))
mockNuxtImport('useConnectionRequestsLive', () => () => {})

const stubs = {
  CommunityShareMenu: true,
  CommunityFriendTagMenu: true,
  CommunityFriendTagChips: true,
  CommunityConnectionRequestModal: true,
  AccountContactsEmptyArt: true
}

beforeEach(() => {
  friends.value = []
  loading.value = false
  vi.clearAllMocks()
})

describe('AccountContactsTab', () => {
  it('opens the dock Messages popup on the contact from the row Message button', async () => {
    friends.value = [person()]
    const wrapper = await mountSuspended(ContactsTab, { global: { stubs } })

    const button = wrapper.find('button[aria-label="Message"]')
    expect(button.exists()).toBe(true)
    await button.trigger('click')

    expect(openMessagesWith).toHaveBeenCalledWith({
      id: 'p1',
      username: 'ada',
      display_name: 'Ada Lovelace',
      avatar_url: null
    })
  })

  it('offers a Message button on every listed contact', async () => {
    friends.value = [
      person(),
      person({ id: 'p2', username: 'bob', display_name: 'Bob' })
    ]
    const wrapper = await mountSuspended(ContactsTab, { global: { stubs } })

    expect(wrapper.findAll('button[aria-label="Message"]')).toHaveLength(2)
  })

  it('keeps the empty invite surface free of a Message control', async () => {
    const wrapper = await mountSuspended(ContactsTab, { global: { stubs } })

    expect(wrapper.text()).toContain('Your circle starts here')
    expect(wrapper.find('button[aria-label="Message"]').exists()).toBe(false)
  })
})
