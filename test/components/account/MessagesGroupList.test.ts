// The group-DM section above the 1:1 inbox, plus the create-group flow. What it
// owes the reader: rows that say who the group is and what happened last (with
// the "You: " prefix and an unread accent), an empty line that is not shown
// while the first load is still running, and a create dialog that cannot be
// submitted into a server-side rejection — a group needs a name AND at least one
// mutual contact. When the RPC does refuse, the reason has to reach the user.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import type { VueWrapper } from '@vue/test-utils'
import MessagesGroupList from '~/components/account/MessagesGroupList.vue'
import type { DmGroup } from '~/composables/community/useDmGroups'
import type { RelationPerson } from '~/composables/community/useCommunityContacts'

const groups = ref<DmGroup[]>([])
const loading = ref(false)
const createResult = ref<{ groupId?: string, error?: string }>({ groupId: 'g-new' })
const createGroup = vi.fn(async (title: string, members: string[]) => {
  // The real one re-reads the inbox, which is how the caller finds the new row.
  if (createResult.value.groupId) {
    groups.value = [group({ id: createResult.value.groupId, title, lastMessagePreview: null })]
  }
  void members
  return createResult.value
})
vi.mock('~/composables/community/useDmGroups', () => ({
  useDmGroups: () => ({ groups, loading, createGroup })
}))

const contacts = ref<RelationPerson[]>([])
vi.mock('~/composables/community/useCommunityContacts', () => ({
  canDm: (p: { followsViewer: boolean }) => p.followsViewer,
  useCommunityContacts: () => ({ contacts })
}))

const { notifyMock } = vi.hoisted(() => ({
  notifyMock: vi.fn((_n: { level: string, title: string }) => {})
}))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

// The dialog portals to <body>; rendering its #body slot inline keeps the whole
// create flow (gating, selection, submit) assertable on the wrapper.
const stubs = {
  UiModal: {
    props: ['open', 'title'],
    template: '<div v-if="open" class="dialog"><slot name="body" /></div>'
  }
}

function group(over: Partial<DmGroup> = {}): DmGroup {
  return {
    id: 'g1',
    title: 'Trading desk',
    creatorId: 'peer-1',
    lastMessageAt: new Date().toISOString(),
    lastMessagePreview: 'markets are open',
    lastMessageMine: false,
    unread: false,
    ...over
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

const mount = (): Promise<VueWrapper> =>
  mountSuspended(MessagesGroupList, { global: { stubs } }) as Promise<VueWrapper>

function button(wrapper: VueWrapper, label: string) {
  return wrapper.findAll('button').find((b) => b.text().trim() === label)
}

/** A contact row inside the create dialog's picker, by name. */
function memberButton(wrapper: VueWrapper, name: string) {
  return wrapper.findAll('.dialog button').find((b) => b.text().includes(name))!
}

async function openDialog(wrapper: VueWrapper): Promise<void> {
  await wrapper.find('button[aria-label="New group"]').trigger('click')
}

beforeEach(() => {
  groups.value = []
  loading.value = false
  contacts.value = [person()]
  createResult.value = { groupId: 'g-new' }
  vi.clearAllMocks()
})

describe('AccountMessagesGroupList — the list', () => {
  it('always offers the create affordance, and invites an empty list to use it', async () => {
    const wrapper = await mount()
    expect(wrapper.text()).toContain('Groups')
    expect(wrapper.find('button[aria-label="New group"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('No groups yet. Start one with your contacts.')
  })

  it('says nothing about emptiness while the first load is still running', async () => {
    loading.value = true
    const wrapper = await mount()
    expect(wrapper.text()).not.toContain('No groups yet')
  })

  it('previews the last line, marking the viewer own and an untouched group', async () => {
    groups.value = [
      group({ id: 'g1', lastMessageMine: true, lastMessagePreview: '  see   you  ' }),
      group({ id: 'g2', title: 'Quiet', lastMessagePreview: null })
    ]
    const wrapper = await mount()
    const rows = wrapper.findAll('li')
    expect(rows[0]!.text()).toContain('Trading desk')
    expect(rows[0]!.text()).toContain('You: see you')
    expect(rows[1]!.text()).toContain('No messages yet.')
  })

  it('accents an unread group and emits it when opened', async () => {
    groups.value = [group({ id: 'g1', unread: true }), group({ id: 'g2', title: 'Read' })]
    const wrapper = await mount()

    const rows = wrapper.findAll('li button')
    expect(rows[0]!.classes()).toContain('border-l-primary')
    expect(rows[0]!.find('.bg-primary').exists()).toBe(true)
    expect(rows[1]!.classes()).toContain('border-l-transparent')
    expect(rows[1]!.find('.bg-primary').exists()).toBe(false)

    await rows[1]!.trigger('click')
    const opened = wrapper.emitted('open')
    expect(opened).toHaveLength(1)
    expect((opened![0]![0] as DmGroup).id).toBe('g2')
  })
})

describe('AccountMessagesGroupList — creating a group', () => {
  it('refuses to submit until the group has a name and a member', async () => {
    const wrapper = await mount()
    await openDialog(wrapper)

    const confirm = () => button(wrapper, 'Create group')!
    expect(confirm().attributes('disabled')).toBeDefined()

    await wrapper.find('input').setValue('Desk')
    expect(confirm().attributes('disabled')).toBeDefined()

    await memberButton(wrapper, 'Ada Lovelace').trigger('click')
    expect(confirm().attributes('disabled')).toBeUndefined()

    // Deselecting the only member takes the option away again.
    await memberButton(wrapper, 'Ada Lovelace').trigger('click')
    expect(confirm().attributes('disabled')).toBeDefined()

    await confirm().trigger('click')
    expect(createGroup).not.toHaveBeenCalled()
  })

  it('says so when there is nobody eligible to add', async () => {
    contacts.value = []
    const wrapper = await mount()
    await openDialog(wrapper)
    expect(wrapper.find('.dialog').text()).toContain('You need mutual contacts to start a group.')
    expect(button(wrapper, 'Create group')!.attributes('disabled')).toBeDefined()
  })

  it('creates with the chosen title and members, then opens the new group', async () => {
    contacts.value = [person(), person({ id: 'p2', display_name: 'Grace Hopper', username: 'grace' })]
    const wrapper = await mount()
    await openDialog(wrapper)

    await wrapper.find('input').setValue('Desk')
    await memberButton(wrapper, 'Grace Hopper').trigger('click')
    await button(wrapper, 'Create group')!.trigger('click')
    await vi.waitFor(() => expect(wrapper.emitted('open')).toHaveLength(1))

    expect(createGroup).toHaveBeenCalledWith('Desk', ['p2'])
    expect((wrapper.emitted('open')![0]![0] as DmGroup).id).toBe('g-new')
    // Dialog closed and the form reset, so the next open starts clean.
    expect(wrapper.find('.dialog').exists()).toBe(false)
    await openDialog(wrapper)
    expect((wrapper.find('input').element as HTMLInputElement).value).toBe('')
    expect(button(wrapper, 'Create group')!.attributes('disabled')).toBeDefined()
  })

  it('surfaces the reason the server refused and keeps the dialog open', async () => {
    createResult.value = { error: 'notAContact' }
    const wrapper = await mount()
    await openDialog(wrapper)

    await wrapper.find('input').setValue('Desk')
    await memberButton(wrapper, 'Ada Lovelace').trigger('click')
    await button(wrapper, 'Create group')!.trigger('click')
    await vi.waitFor(() => expect(notifyMock).toHaveBeenCalled())

    expect(notifyMock).toHaveBeenCalledWith({
      level: 'error',
      title: 'Groups can only include mutual contacts.'
    })
    expect(wrapper.emitted('open')).toBeUndefined()
    expect(wrapper.find('.dialog').exists()).toBe(true)
  })

  it('cancelling leaves nothing behind', async () => {
    const wrapper = await mount()
    await openDialog(wrapper)
    await wrapper.find('input').setValue('Desk')
    await button(wrapper, 'Cancel')!.trigger('click')

    expect(createGroup).not.toHaveBeenCalled()
    expect(wrapper.find('.dialog').exists()).toBe(false)
  })
})
