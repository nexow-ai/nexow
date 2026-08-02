// CommunityContactTagFilter: the row that narrows the Contacts feed to one of
// the viewer's own labels — Friends only, Family only, Work only.
//
// The promise that carries the feature is that the row is built from tags
// ACTUALLY IN USE, never from the registry: a chip for a tag nobody wears could
// only ever return an empty feed, so before the first tag exists the row must
// not render at all. Beyond that it is a controlled radio — it asks the parent
// to switch, keeps the active chip in the tag's own colour (the same colour its
// icon wears on profiles and post headers), and clicking the active chip clears
// the filter rather than re-applying it.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, flushPromises, type VueWrapper } from '@vue/test-utils'
import { nextTick, ref } from 'vue'
import ContactTagFilter from '~/components/community/ContactTagFilter.vue'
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
  from: vi.fn(() => ({ select: () => selectChain() })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

const userId = ref<string | null>('viewer-1')
mockNuxtImport('useAuth', () => () => ({ userId }))

function tag(contactId: string, slug: string): Row {
  return { owner_id: 'viewer-1', contact_id: contactId, tag: slug }
}

/** The row pulls its own tags in onMounted, so a mount is only settled once
 *  that fetch has landed — same beat the real UI shows chips on. */
async function mount(modelValue: string | null = null): Promise<VueWrapper> {
  const wrapper = await mountSuspended(ContactTagFilter, { props: { modelValue } })
  await flushPromises()
  await nextTick()
  return wrapper as unknown as VueWrapper
}

/** Chip labels without the trailing count, so assertions read like the UI. */
function labels(wrapper: VueWrapper): string[] {
  return wrapper.findAll('button').map((b) => b.text().replace(/\s*\d+$/, ''))
}

beforeEach(() => {
  state.rows = []
  vi.clearAllMocks()
  // Module singleton: every case starts from an empty map.
  useContactTags().reset()
})

describe('CommunityContactTagFilter', () => {
  it('renders nothing at all until the viewer has tagged someone', async () => {
    const wrapper = await mount()

    expect(wrapper.findAll('button')).toHaveLength(0)
    expect(wrapper.text()).toBe('')
  })

  it('offers only the tags in use, registry-ordered, each with its contact count', async () => {
    state.rows = [tag('u1', 'work'), tag('u2', 'work'), tag('u3', 'friend')]
    const wrapper = await mount()

    // "All" leads, then friend before work — registry order, not load order.
    expect(labels(wrapper)).toEqual(['All', 'Friend', 'Work'])
    const chips = wrapper.findAll('button')
    expect(chips[1]!.text()).toContain('1')
    expect(chips[2]!.text()).toContain('2')
    // A registry tag nobody wears is not a chip.
    expect(labels(wrapper)).not.toContain('Family')
    expect(wrapper.find('[role="group"]').attributes('aria-label')).toBe('Filter contacts by tag')
  })

  it('presses All when nothing is selected, and the tag when one is', async () => {
    state.rows = [tag('u1', 'friend'), tag('u2', 'work')]
    const wrapper = await mount()

    let pressed = wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]!.text()).toBe('All')

    await wrapper.setProps({ modelValue: 'work' })
    pressed = wrapper.findAll('button').filter((b) => b.attributes('aria-pressed') === 'true')
    expect(pressed).toHaveLength(1)
    expect(pressed[0]!.text()).toContain('Work')
  })

  it('dresses the active chip in that tag\'s own colour', async () => {
    state.rows = [tag('u1', 'friend')]
    const wrapper = await mount('friend')

    // Emerald is Friend's colour everywhere else in the app too — the chip is
    // not styled generically "selected".
    const chip = wrapper.findAll('button')[1]!
    expect(chip.classes().join(' ')).toContain('emerald')

    await wrapper.setProps({ modelValue: null })
    expect(wrapper.findAll('button')[1]!.classes()).not.toContain('bg-emerald-500/15')
  })

  it('asks the parent to filter instead of filtering itself', async () => {
    state.rows = [tag('u1', 'friend')]
    const wrapper = await mount()

    await wrapper.findAll('button')[1]!.trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([['friend']])
    // Controlled: without a new prop it still shows the old selection.
    expect(wrapper.findAll('button')[0]!.attributes('aria-pressed')).toBe('true')
  })

  it('clicking the active chip clears the filter rather than re-applying it', async () => {
    state.rows = [tag('u1', 'friend')]
    const wrapper = await mount('friend')

    await wrapper.findAll('button')[1]!.trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })

  it('All always clears, even when it is already the selection', async () => {
    state.rows = [tag('u1', 'friend')]
    const wrapper = await mount()

    await wrapper.findAll('button')[0]!.trigger('click')

    expect(wrapper.emitted('update:modelValue')).toEqual([[null]])
  })

  it('shows an unregistered slug rather than dropping the viewer\'s own label', async () => {
    state.rows = [tag('u1', 'neighbour')]
    const wrapper = await mount()

    expect(labels(wrapper)).toEqual(['All', 'neighbour'])
  })
})
