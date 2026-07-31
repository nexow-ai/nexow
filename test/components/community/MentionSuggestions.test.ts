// CommunityMentionSuggestions — the @mention autocomplete list. It renders in
// flow above the input (never floated), so the things worth pinning down are
// behavioural: one row per suggestion in the order it was given, a readable
// name for a profile that has none, the keyboard highlight landing on the right
// row, and picking firing on MOUSEDOWN with the default prevented — a plain
// click would blur the input and close the list before the pick ever ran.

import { describe, it, expect } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import MentionSuggestions from '~/components/community/MentionSuggestions.vue'
import type { MentionSuggestion } from '~/composables/community/useMentionSuggestions'

function suggestion(over: Partial<MentionSuggestion> = {}): MentionSuggestion {
  return {
    id: 's1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    ...over
  }
}

const three = [
  suggestion(),
  suggestion({ id: 's2', username: 'grace', display_name: null }),
  suggestion({ id: 's3', username: null, display_name: null })
]

describe('CommunityMentionSuggestions', () => {
  it('renders a row per suggestion, in the order given', async () => {
    const wrapper = await mountSuspended(MentionSuggestions, { props: { suggestions: three } })
    const rows = wrapper.findAll('button')
    expect(rows).toHaveLength(3)
    expect(rows[0]!.text()).toContain('Ada Lovelace')
    expect(rows[1]!.text()).toContain('grace')
    expect(rows[2]!.text()).toContain('Nexow user')
  })

  it('shows the handle beside the name so two "Ada"s are still distinguishable', async () => {
    const wrapper = await mountSuspended(MentionSuggestions, {
      props: {
        suggestions: [suggestion(), suggestion({ id: 's2', username: 'ada2' })]
      }
    })
    expect(wrapper.text()).toContain('@ada')
    expect(wrapper.text()).toContain('@ada2')
  })

  it('highlights only the keyboard-selected row', async () => {
    const wrapper = await mountSuspended(MentionSuggestions, {
      props: { suggestions: three, highlighted: 1 }
    })
    const rows = wrapper.findAll('button')
    expect(rows[0]!.classes()).not.toContain('bg-elevated')
    expect(rows[1]!.classes()).toContain('bg-elevated')
    expect(rows[2]!.classes()).not.toContain('bg-elevated')
  })

  it('highlights nothing when no row is selected', async () => {
    const wrapper = await mountSuspended(MentionSuggestions, { props: { suggestions: three } })
    // Default `highlighted` is -1: nothing matches, so no row is pre-selected.
    expect(wrapper.findAll('button.bg-elevated')).toHaveLength(0)
  })

  it('picks on mousedown, with the default prevented so the input keeps focus', async () => {
    const wrapper = await mountSuspended(MentionSuggestions, { props: { suggestions: three } })
    const event = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    wrapper.findAll('button')[1]!.element.dispatchEvent(event)
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('pick')).toHaveLength(1)
    expect(wrapper.emitted('pick')![0]![0]).toMatchObject({ id: 's2', username: 'grace' })
    expect(event.defaultPrevented).toBe(true)
  })

  it('renders an empty shell rather than a stray box of nothing', async () => {
    const wrapper = await mountSuspended(MentionSuggestions, { props: { suggestions: [] } })
    expect(wrapper.findAll('button')).toHaveLength(0)
  })
})
