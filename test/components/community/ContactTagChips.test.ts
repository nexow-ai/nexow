// CommunityContactTagChips: the viewer's own labels rendered beside the person
// they belong to — on their profile, in the contacts list, on their posts.
//
// This is where the "understandable at a glance" promise is actually kept, so
// the cases pin the things that would quietly break it: every chip carries the
// tag's OWN icon (colour alone excludes anyone who can't separate amber from
// orange), a compact chip drops the visible text but never the accessible name,
// a capped row still names the hidden tags rather than swallowing them, and a
// slug the registry has never heard of renders as itself instead of vanishing.
//
// It also has to be safe to drop into a layout unconditionally — a feed row does
// not know whether the viewer tagged that author — so an untagged contact must
// render nothing at all, not an empty box with a gap around it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import ContactTagChips from '~/components/community/ContactTagChips.vue'
import { useContactTags } from '~/composables/community/useContactTags'

enableAutoUnmount(afterEach)

type Row = Record<string, unknown>

const state = { rows: [] as Row[] }

function selectChain() {
  const chain: Record<string, unknown> = {
    eq: () => chain,
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: state.rows, error: null }).then(...args)
  }
  return chain
}

const client = {
  from: vi.fn(() => ({
    select: () => selectChain(),
    insert: () => Promise.resolve({ error: null }),
    delete: () => ({ eq: function () { return this }, then: (...a: Parameters<Promise<unknown>['then']>) => Promise.resolve({ error: null }).then(...a) })
  })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

const userId = ref<string | null>('viewer-1')
mockNuxtImport('useAuth', () => () => ({ userId }))

function tag(slug: string, contactId = 'u1'): Row {
  return { owner_id: 'viewer-1', contact_id: contactId, tag: slug }
}

/** The row pulls its own tags in onMounted — a mount isn't settled until it has. */
async function mount(props: Record<string, unknown> = {}): Promise<VueWrapper> {
  const wrapper = await mountSuspended(ContactTagChips, {
    props: { contactId: 'u1', ...props }
  })
  await flushPromises()
  await nextTick()
  return wrapper as unknown as VueWrapper
}

/** Icon names in render order — UIcon keeps its `name` on the rendered element. */
function icons(wrapper: VueWrapper): string[] {
  return wrapper.findAll('[name^="i-lucide-"]').map((el) => el.attributes('name') ?? '')
}

beforeEach(() => {
  state.rows = []
  userId.value = 'viewer-1'
  vi.clearAllMocks()
  useContactTags().reset()
})

describe('CommunityContactTagChips', () => {
  it('renders nothing for an untagged contact, so callers can drop it in blind', async () => {
    const wrapper = await mount()

    expect(wrapper.find('[role="group"]').exists()).toBe(false)
    expect(wrapper.text()).toBe('')
  })

  it('names each tag and gives it its own icon, in registry order', async () => {
    state.rows = [tag('work'), tag('friend')]
    const wrapper = await mount()

    // Friend leads because the registry says so, not because it loaded first.
    expect(wrapper.text()).toBe('FriendWork')
    expect(icons(wrapper)).toEqual(['i-lucide-heart-handshake', 'i-lucide-briefcase'])
    // Friend's emerald, the same hue its chip wears in the feed filter.
    expect(wrapper.html()).toContain('bg-emerald-500/15')
  })

  it('labels the row with every tag on it, for a screen reader', async () => {
    state.rows = [tag('friend'), tag('family')]
    const wrapper = await mount()

    const group = wrapper.find('[role="group"]')
    // role="group" and not a bare div: aria-label is only honoured with a role.
    expect(group.exists()).toBe(true)
    expect(group.attributes('aria-label')).toBe('Your tags: Friend, Family')
  })

  it('compact drops the visible text but never the accessible name', async () => {
    state.rows = [tag('friend')]
    const wrapper = await mount({ compact: true })

    expect(icons(wrapper)).toEqual(['i-lucide-heart-handshake'])
    // The name survives as screen-reader-only text rather than disappearing.
    expect(wrapper.find('.sr-only').text()).toBe('Friend')
  })

  it('caps a long row and still accounts for what it hid', async () => {
    state.rows = [tag('friend'), tag('family'), tag('work'), tag('team')]
    const wrapper = await mount({ max: 2 })

    expect(wrapper.text()).toContain('Friend')
    expect(wrapper.text()).toContain('Family')
    expect(wrapper.text()).not.toContain('Work')
    // Not silently truncated: the count says two more exist…
    expect(wrapper.text()).toContain('+2')
    // …and the row label still names every one of them.
    expect(wrapper.find('[role="group"]').attributes('aria-label'))
      .toBe('Your tags: Friend, Family, Work, Team')
  })

  it('shows no overflow chip when the cap is not reached', async () => {
    state.rows = [tag('friend')]
    const wrapper = await mount({ max: 3 })

    expect(wrapper.text()).toBe('Friend')
    expect(wrapper.text()).not.toContain('+')
  })

  it('shows an unregistered slug as itself, in neutral styling', async () => {
    state.rows = [tag('neighbour')]
    const wrapper = await mount()

    // A label the viewer set is never allowed to silently vanish.
    expect(wrapper.text()).toBe('neighbour')
    expect(icons(wrapper)).toEqual(['i-lucide-tag'])
    expect(wrapper.html()).toContain('bg-neutral-500/15')
  })

  it('shows only the tags on the contact it was given', async () => {
    state.rows = [tag('friend', 'u1'), tag('work', 'u2')]
    const wrapper = await mount({ contactId: 'u2' })

    expect(wrapper.text()).toBe('Work')
  })

  it('follows the store when a tag is added elsewhere', async () => {
    state.rows = [tag('friend')]
    const wrapper = await mount()
    expect(wrapper.text()).toBe('Friend')

    // Tagged from the profile hero while this row is on screen.
    const store = useContactTags()
    await store.addTag('u1', 'work')
    await nextTick()

    expect(wrapper.text()).toBe('FriendWork')
  })
})
