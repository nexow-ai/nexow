// One relation list for the Messages tab: Contacts, Followers, Following and the
// Blocked view, all from the same component. The promises worth holding it to:
// each view names its own emptiness, the DM affordance mirrors the server rule
// (you may message people who follow you — everything else is a hinted-disabled
// control, never a button that fails), the per-row menu offers only the actions
// that make sense for the view you are in, Blocked is unblock-only, and a failed
// mutation surfaces as an error rather than a silently unchanged list.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import MessagesRelations from '~/components/account/MessagesRelations.vue'
import type { RelationPerson } from '~/composables/community/useCommunityContacts'

const contacts = ref<RelationPerson[]>([])
const followers = ref<RelationPerson[]>([])
const following = ref<RelationPerson[]>([])
const blocked = ref<RelationPerson[]>([])
const unreadByPeer = ref<Record<string, number>>({})

type MutationResult = Promise<{ error?: string }>
const followBack = vi.fn((_p: RelationPerson): MutationResult => Promise.resolve({}))
const unfollow = vi.fn((_p: RelationPerson): MutationResult => Promise.resolve({}))
const removeContact = vi.fn((_p: RelationPerson): MutationResult => Promise.resolve({}))
const block = vi.fn((_p: RelationPerson): MutationResult => Promise.resolve({}))
const unblock = vi.fn((_p: RelationPerson): MutationResult => Promise.resolve({}))
const markPeerRead = vi.fn((_id: string) => {})

vi.mock('~/composables/community/useCommunityContacts', () => ({
  // The real rule, kept real: the whole point of the DM control is that it
  // agrees with public.can_dm.
  canDm: (person: { followsViewer: boolean }) => person.followsViewer,
  useCommunityContacts: () => ({
    contacts, followers, following, blocked, unreadByPeer,
    followBack, unfollow, removeContact, block, unblock, markPeerRead
  })
}))

const onlineIds = ref<string[]>([])
vi.mock('~/composables/community/useDmPresence', () => ({
  useDmPresence: () => ({ isOnline: (id: string) => onlineIds.value.includes(id) })
}))

// Hoisted: the factory below dereferences it while the mock is registered, which
// happens before this file's own consts are initialised.
const { notifyMock } = vi.hoisted(() => ({
  notifyMock: vi.fn((_n: { level: string, title: string }) => {})
}))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

// The dropdown portals its panel to <body> and only mounts it once opened;
// rendering the item groups inline is what lets this suite assert WHICH actions
// each view offers, which is the part that differs per kind.
//
// The contact-tag controls are stubbed to markers: their own suites cover what
// they render, and left real their tag list would land in `.menu-item` too and
// drown the row actions this suite is about.
const stubs = {
  UDropdownMenu: {
    props: ['items'],
    template: `<div class="menu"><slot />
      <button
        v-for="item in items.flat()"
        :key="item.label"
        class="menu-item"
        :data-label="item.label"
        @click="item.onSelect()"
      >{{ item.label }}</button>
    </div>`
  },
  CommunityContactTagMenu: {
    props: ['contactId', 'isContact'],
    template: '<span class="tag-menu" :data-contact="contactId" :data-can-tag="String(isContact)" />'
  },
  CommunityContactTagChips: {
    props: ['contactId'],
    template: '<span class="tag-chips" :data-contact="contactId" />'
  }
}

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

type Kind = 'contacts' | 'followers' | 'following' | 'blocked'
const mount = (kind: Kind): Promise<VueWrapper> =>
  mountSuspended(MessagesRelations, { props: { kind }, global: { stubs } }) as Promise<VueWrapper>

function menuLabels(wrapper: VueWrapper): string[] {
  return wrapper.findAll('.menu-item').map((b) => b.attributes('data-label') ?? '')
}

/** A labelled UButton (Follow / Unblock) — matched exactly so "Unfollow" in the
 *  row menu can never stand in for "Follow". */
function labelled(root: { findAll: VueWrapper['findAll'] }, label: string) {
  return root.findAll('button').find((b) => b.text().trim() === label)
}

beforeEach(() => {
  contacts.value = []
  followers.value = []
  following.value = []
  blocked.value = []
  unreadByPeer.value = {}
  onlineIds.value = []
  vi.clearAllMocks()
})

describe('AccountMessagesRelations — empty states', () => {
  it('explains the emptiness of each view in its own words', async () => {
    const cases: Array<[Kind, string]> = [
      ['contacts', 'When you and someone follow each other'],
      ['followers', 'No followers yet.'],
      ['following', "You're not following anyone yet."],
      ['blocked', "You haven't blocked anyone."]
    ]
    for (const [kind, copy] of cases) {
      const wrapper = await mount(kind)
      expect(wrapper.text()).toContain(copy)
      expect(wrapper.findAll('li')).toHaveLength(0)
    }
  })
})

describe('AccountMessagesRelations — the DM affordance', () => {
  it('opens a chat for someone who follows the viewer, clearing their unread pip first', async () => {
    contacts.value = [person()]
    unreadByPeer.value = { p1: 2 }
    const wrapper = await mount('contacts')

    expect(wrapper.find('button[aria-label="Direct messages unavailable"]').exists()).toBe(false)
    await wrapper.find('button[aria-label="Open chat"]').trigger('click')

    expect(markPeerRead).toHaveBeenCalledWith('p1')
    expect(wrapper.emitted('open')).toHaveLength(1)
    expect((wrapper.emitted('open')![0]![0] as RelationPerson).id).toBe('p1')
  })

  it('hints instead of offering a chat with someone who has not followed back', async () => {
    following.value = [person({ followsViewer: false })]
    const wrapper = await mount('following')

    expect(wrapper.find('button[aria-label="Open chat"]').exists()).toBe(false)
    const disabled = wrapper.find('button[aria-label="Direct messages unavailable"]')
    expect(disabled.exists()).toBe(true)
    expect(disabled.attributes('disabled')).toBeDefined()

    await disabled.trigger('click')
    expect(wrapper.emitted('open')).toBeUndefined()
  })
})

describe('AccountMessagesRelations — rows and per-view actions', () => {
  it('offers follow-back only to followers the viewer does not follow yet', async () => {
    followers.value = [
      person({ id: 'p1', display_name: 'New Fan', followedByViewer: false }),
      person({ id: 'p2', display_name: 'Mutual', followedByViewer: true })
    ]
    const wrapper = await mount('followers')

    const rows = wrapper.findAll('li')
    expect(labelled(rows[0]!, 'Follow')).toBeTruthy()
    expect(labelled(rows[1]!, 'Follow')).toBeUndefined()

    await labelled(rows[0]!, 'Follow')!.trigger('click')
    expect(followBack).toHaveBeenCalledTimes(1)
    expect(followBack.mock.calls[0]![0]!.id).toBe('p1')
  })

  it('scopes the row menu to the actions the current view can perform', async () => {
    contacts.value = [person()]
    expect(menuLabels(await mount('contacts'))).toEqual(['Remove contact', 'Block'])

    following.value = [person({ followsViewer: false })]
    expect(menuLabels(await mount('following'))).toEqual(['Unfollow', 'Block'])

    // A follower you don't follow has nothing to undo — only Block.
    followers.value = [person({ followedByViewer: false })]
    expect(menuLabels(await mount('followers'))).toEqual(['Block'])

    followers.value = [person({ followedByViewer: true })]
    expect(menuLabels(await mount('followers'))).toEqual(['Unfollow', 'Block'])
  })

  it('runs the menu action against the row it belongs to', async () => {
    contacts.value = [person()]
    const wrapper = await mount('contacts')

    await wrapper.find('.menu-item[data-label="Remove contact"]').trigger('click')
    expect(removeContact).toHaveBeenCalledTimes(1)
    expect(removeContact.mock.calls[0]![0]!.id).toBe('p1')

    await wrapper.find('.menu-item[data-label="Block"]').trigger('click')
    expect(block).toHaveBeenCalledTimes(1)
    expect(block.mock.calls[0]![0]!.id).toBe('p1')
  })

  it('offers tagging on mutual rows only, and never on a blocked one', async () => {
    // A contact IS a mutual follow, so the Contacts view is all-enabled.
    contacts.value = [person()]
    let wrapper = await mount('contacts')
    expect(wrapper.find('.tag-menu').attributes()).toMatchObject({
      'data-contact': 'p1',
      'data-can-tag': 'true'
    })

    // The same control stays visible on a one-way row but disabled — that is
    // where the "connect first" rule is easiest to learn.
    following.value = [person({ followsViewer: false })]
    wrapper = await mount('following')
    expect(wrapper.find('.tag-menu').attributes('data-can-tag')).toBe('false')

    // A follower you follow back is a contact seen from the other side.
    followers.value = [person({ followedByViewer: true, followsViewer: true })]
    wrapper = await mount('followers')
    expect(wrapper.find('.tag-menu').attributes('data-can-tag')).toBe('true')

    blocked.value = [person({ followsViewer: false, followedByViewer: false })]
    wrapper = await mount('blocked')
    expect(wrapper.find('.tag-menu').exists()).toBe(false)
    expect(wrapper.find('.tag-chips').exists()).toBe(false)
  })

  it('reduces the Blocked view to a single way out', async () => {
    blocked.value = [person({ followsViewer: false, followedByViewer: false })]
    unreadByPeer.value = { p1: 5 }
    const wrapper = await mount('blocked')

    expect(wrapper.find('button[aria-label="Open chat"]').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Direct messages unavailable"]').exists()).toBe(false)
    expect(menuLabels(wrapper)).toEqual([])
    // No unread pip either — a blocked thread is not something to come back to.
    expect(wrapper.find('.bg-primary').exists()).toBe(false)

    const unblockButton = labelled(wrapper, 'Unblock')
    expect(unblockButton).toBeTruthy()
    await unblockButton!.trigger('click')
    expect(unblock).toHaveBeenCalledTimes(1)
  })

  it('links a named row to its profile and falls back for a half-filled one', async () => {
    contacts.value = [
      person(),
      person({ id: 'p2', username: null, display_name: null })
    ]
    const wrapper = await mount('contacts')
    const rows = wrapper.findAll('li')
    expect(rows[0]!.text()).toContain('Ada Lovelace')
    expect(rows[0]!.text()).toContain('@ada')
    expect(rows[0]!.find('a[href="/ada"]').exists()).toBe(true)
    expect(rows[1]!.text()).toContain('Unnamed')
    expect(rows[1]!.findAll('a')).toHaveLength(0)
  })

  it('shows presence when it has it, and the unread pip otherwise', async () => {
    contacts.value = [
      person({ id: 'p1' }),
      person({ id: 'p2', display_name: 'Grace' })
    ]
    unreadByPeer.value = { p1: 1, p2: 4 }
    onlineIds.value = ['p1']
    const wrapper = await mount('contacts')

    const rows = wrapper.findAll('li')
    // Online wins the corner: a live dot says more than a pip.
    expect(rows[0]!.find('.dm-online-dot').exists()).toBe(true)
    expect(rows[0]!.find('.bg-primary').exists()).toBe(false)
    expect(rows[1]!.find('.dm-online-dot').exists()).toBe(false)
    expect(rows[1]!.find('.bg-primary').exists()).toBe(true)
  })
})

describe('AccountMessagesRelations — failures', () => {
  it('reports a failed mutation instead of leaving the list silently unchanged', async () => {
    unblock.mockResolvedValueOnce({ error: 'failed' })
    blocked.value = [person()]
    const wrapper = await mount('blocked')

    await labelled(wrapper, 'Unblock')!.trigger('click')
    await Promise.resolve()

    expect(notifyMock).toHaveBeenCalledWith({
      level: 'error',
      title: 'Something went wrong. Please try again.'
    })
  })

  it('stays quiet when the mutation succeeds', async () => {
    contacts.value = [person()]
    const wrapper = await mount('contacts')
    await wrapper.find('.menu-item[data-label="Block"]').trigger('click')
    await Promise.resolve()
    expect(notifyMock).not.toHaveBeenCalled()
  })
})
