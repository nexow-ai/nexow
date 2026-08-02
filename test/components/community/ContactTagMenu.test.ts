// CommunityContactTagMenu: the control that answers "who is this person to me?"
// on a contact's profile.
//
// Two rules from 0105 have to be visible in the UI, not just enforced in the DB.
// The first is contacts-only: someone you merely follow cannot be tagged, and
// the control says so rather than disappearing — a missing button teaches
// nothing about how to earn it. The second is that a person can hold several
// labels at once (Family *and* Work), which is why selecting one has to
// preventDefault and keep the menu open instead of closing after each pick.
//
// The trigger is also the smallest place the colour system shows up: an
// already-tagged contact wears their first tag's icon before the menu is ever
// opened.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import ContactTagMenu from '~/components/community/ContactTagMenu.vue'
import { useContactTags } from '~/composables/community/useContactTags'

enableAutoUnmount(afterEach)

type Row = Record<string, unknown>

interface Write { op: 'insert' | 'delete', payload: Row }

const state = {
  rows: [] as Row[],
  writes: [] as Write[],
  error: null as { message: string, code?: string } | null
}

function selectChain() {
  const chain: Record<string, unknown> = {
    eq: () => chain,
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: state.rows, error: null }).then(...args)
  }
  return chain
}

function deleteChain() {
  const filters: Row = {}
  const chain: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return chain },
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      if (!state.error) state.writes.push({ op: 'delete', payload: { ...filters } })
      return Promise.resolve({ error: state.error }).then(...args)
    }
  }
  return chain
}

const client = {
  from: vi.fn(() => ({
    select: () => selectChain(),
    insert: (row: Row) => {
      if (!state.error) state.writes.push({ op: 'insert', payload: row })
      return Promise.resolve({ error: state.error })
    },
    delete: () => deleteChain()
  })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

const userId = ref<string | null>('viewer-1')
mockNuxtImport('useAuth', () => () => ({ userId }))

const { notifyMock } = vi.hoisted(() => ({
  notifyMock: vi.fn((_n: { level: string, title: string }) => {})
}))
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: notifyMock
}))

// The dropdown portals its panel to <body> and only mounts it once opened;
// rendering the items inline is what lets this suite assert which tags are
// offered, which are checked, and what a pick does.
const stubs = {
  UDropdownMenu: {
    props: ['items'],
    template: `<div class="menu"><slot />
      <button
        v-for="item in items.flat()"
        :key="item.label"
        class="menu-item"
        :data-label="item.label"
        :data-type="item.type"
        :data-icon="item.icon"
        :data-checked="String(!!item.checked)"
        @click="item.onSelect && item.onSelect($event)"
      >{{ item.label }}</button>
    </div>`
  }
}

function tag(slug: string): Row {
  return { owner_id: 'viewer-1', contact_id: 'u1', tag: slug }
}

async function mount(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(ContactTagMenu, {
    props: { contactId: 'u1', isContact: true, name: 'Ada', ...props },
    global: { stubs }
  })
  await flushPromises()
  await nextTick()
  return wrapper as unknown as VueWrapper
}

function items(wrapper: VueWrapper) {
  return wrapper.findAll('.menu-item[data-type="checkbox"]')
}

beforeEach(() => {
  state.rows = []
  state.writes = []
  state.error = null
  userId.value = 'viewer-1'
  vi.clearAllMocks()
  useContactTags().reset()
})

describe('CommunityContactTagMenu', () => {
  it('offers the whole registry, in order, each with its own icon', async () => {
    const wrapper = await mount()

    expect(items(wrapper).map((b) => b.attributes('data-label'))).toEqual([
      'Friend', 'Family', 'Partner', 'Work', 'Team', 'School', 'Mentor', 'Favourite'
    ])
    // Colour can't survive a screenshot or a colourblind viewer; the icon can.
    const icons = items(wrapper).map((b) => b.attributes('data-icon'))
    expect(new Set(icons).size).toBe(icons.length)
    expect(icons[0]).toBe('i-lucide-heart-handshake')
  })

  it('checks the tags already on this contact and nothing else', async () => {
    state.rows = [tag('friend'), tag('work')]
    const wrapper = await mount()

    const checked = items(wrapper)
      .filter((b) => b.attributes('data-checked') === 'true')
      .map((b) => b.attributes('data-label'))
    expect(checked).toEqual(['Friend', 'Work'])
  })

  it('picking a tag writes it and keeps the menu open for the next one', async () => {
    const wrapper = await mount()
    const preventDefault = vi.fn()

    await items(wrapper)[1]!.trigger('click', { preventDefault })
    await flushPromises()

    expect(state.writes).toEqual([
      { op: 'insert', payload: { owner_id: 'viewer-1', contact_id: 'u1', tag: 'family' } }
    ])
    // People tag in bursts — Family *and* Work — so the menu must not close.
    expect(preventDefault).toHaveBeenCalled()
    expect(items(wrapper)[1]!.attributes('data-checked')).toBe('true')
  })

  it('picking a checked tag takes it off again', async () => {
    state.rows = [tag('friend')]
    const wrapper = await mount()

    await items(wrapper)[0]!.trigger('click')
    await flushPromises()

    expect(state.writes).toEqual([
      { op: 'delete', payload: { owner_id: 'viewer-1', contact_id: 'u1', tag: 'friend' } }
    ])
    expect(items(wrapper)[0]!.attributes('data-checked')).toBe('false')
  })

  it('says the relationship ended rather than a generic failure', async () => {
    const wrapper = await mount()
    // The only way to earn 42501 here: the pair is no longer a mutual follow.
    state.error = { message: 'violates row-level security policy', code: '42501' }

    await items(wrapper)[0]!.trigger('click')
    await flushPromises()

    expect(notifyMock).toHaveBeenCalledWith({
      level: 'error',
      title: 'You\'re no longer connected, so this tag can\'t be saved.'
    })
    // …and the chip rolls back, so the UI never claims a tag that isn't stored.
    expect(items(wrapper)[0]!.attributes('data-checked')).toBe('false')
  })

  it('reports any other rejection as a plain save failure', async () => {
    const wrapper = await mount()
    state.error = { message: 'network' }

    await items(wrapper)[0]!.trigger('click')
    await flushPromises()

    expect(notifyMock).toHaveBeenCalledWith({
      level: 'error',
      title: 'Couldn\'t save that tag. Please try again.'
    })
  })

  it('wears the first applied tag\'s icon before the menu is ever opened', async () => {
    state.rows = [tag('work')]
    const wrapper = await mount()

    const trigger = wrapper.find('.menu button:not(.menu-item)')
    expect(trigger.html()).toContain('briefcase')
    expect(wrapper.find('.menu').text()).toContain('Edit tags')
  })

  it('invites the first tag when there is none yet', async () => {
    const wrapper = await mount()

    expect(wrapper.find('.menu').text()).toContain('Add tag')
  })

  it('disables itself — visibly — for someone who is not a contact', async () => {
    const wrapper = await mount({ isContact: false })

    // No menu at all: there is nothing to offer until the follow is mutual.
    expect(wrapper.find('.menu').exists()).toBe(false)
    const button = wrapper.find('button')
    expect(button.attributes('disabled')).toBeDefined()
    // Still present and still named, so the rule is discoverable.
    expect(button.attributes('aria-label')).toBe('Add tag')
  })
})
