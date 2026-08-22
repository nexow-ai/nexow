// The bot workbench's tab strip — the surface that makes a bot authored the way a widget is.
//
// The assertions worth having here are the GATES, because each one encodes a decision that
// is easy to undo by accident:
//   · Chat is offered on a bot that does not exist yet (its first turn creates the bot,
//     exactly as a widget's first prompt creates the widget),
//   · Code and Runs are not (there is no source to edit and no history to show),
//   · and the selection retreats rather than leaving an empty body when the bot goes away.

import { describe, it, expect, vi } from 'vitest'
import { ref, computed } from 'vue'
import { mountSuspended, mockNuxtImport } from '@nuxt/test-utils/runtime'
import BotWorkbench from '~/components/bots/BotWorkbench.vue'
import { emptyBuilder } from '~/bots/builder'
import { builderToDoc, serializeBotDoc } from '~/bots/source'

const CODE = serializeBotDoc(builderToDoc(emptyBuilder()))

const historyState = ref<unknown[]>([])
const activeCode = ref(CODE)
const runsState = ref<{ id: string; bot_id: string; status: string; started_at: string; duration_ms: number; logs: unknown[]; error: string | null }[]>([])
const commitSpy = vi.fn(async () => ({ applied: true, version: { id: 'v1' } }))

mockNuxtImport('useBotVersions', () => () => ({
  history: computed(() => historyState.value),
  activeVersion: computed(() => null),
  activeVersionId: computed(() => null),
  activeDoc: computed(() => null),
  activeCode: computed(() => activeCode.value),
  loading: ref(false),
  loaded: computed(() => true),
  error: ref(null),
  isModified: (draft: string) => draft.trim() !== activeCode.value.trim(),
  load: vi.fn(),
  commit: commitSpy,
  restore: vi.fn(),
  discard: vi.fn()
}))
mockNuxtImport('useBotRuns', () => () => ({
  runs: runsState,
  counts: ref({ runs24h: 0, errorRuns24h: 0, signals24h: 0 }),
  loaded: ref(true),
  load: vi.fn(),
  add: vi.fn(),
  start: vi.fn(),
  stop: vi.fn()
}))
mockNuxtImport('useBotChat', () => () => ({
  messages: computed(() => []),
  draft: ref(''),
  busy: ref(false),
  loaded: computed(() => true),
  load: vi.fn(),
  send: vi.fn(),
  retry: vi.fn(),
  stop: vi.fn(),
  clear: vi.fn()
}))

/** The SegmentedControl mirrors its labels in an aria-hidden row, so a tab is identified
 *  by aria-label rather than by text (see the segmented-control mirror-row gotcha). */
function tabLabels(wrapper: { findAll: (s: string) => { attributes: (a: string) => string | undefined, text: () => string }[] }) {
  return wrapper.findAll('button')
    .map((b) => b.attributes('aria-label') || b.text().trim())
    .filter(Boolean)
}

const slots = { bot: '<p data-bot-slot>the guided form</p>' }

describe('BotWorkbench', () => {
  it('offers Bot and Chat on a bot that does not exist yet', async () => {
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: null }, slots })
    const labels = tabLabels(wrapper as never)
    expect(labels).toContain('Bot')
    // The first chat turn is what CREATES the bot, so the tab has to be reachable before
    // there is one — the same way a widget's first prompt creates the widget.
    expect(labels).toContain('Chat')
  })

  it('hides Code and Runs until the bot exists', async () => {
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: null }, slots })
    const labels = tabLabels(wrapper as never)
    expect(labels).not.toContain('Code')
    expect(labels).not.toContain('Runs')
  })

  it('shows every tab for a saved bot', async () => {
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: 'bot-1' }, slots })
    const labels = tabLabels(wrapper as never)
    expect(labels).toEqual(expect.arrayContaining(['Bot', 'Chat', 'Code', 'Runs']))
  })

  it('renders the host\'s build surface in the Bot tab', async () => {
    // The panel keeps owning the on-ramps (AI composer, templates, cloud connections);
    // the workbench only frames them.
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: 'bot-1' }, slots })
    expect(wrapper.find('[data-bot-slot]').exists()).toBe(true)
  })

  it('retreats to a tab that exists when the bot goes away', async () => {
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: 'bot-1' }, slots })
    const code = wrapper.findAll('button').find((b) => (b.attributes('aria-label') || b.text()) === 'Code')
    await code!.trigger('click')
    expect(wrapper.text()).toContain('bot.json')
    // The bot is deleted, or the panel moved to a fresh draft.
    await wrapper.setProps({ botId: null })
    expect(wrapper.find('[data-bot-slot]').exists()).toBe(true)
    expect(tabLabels(wrapper as never)).not.toContain('Code')
  })

  it('lists this bot\'s runs, and only this bot\'s', async () => {
    runsState.value = [
      { id: 'r1', bot_id: 'bot-1', status: 'ok', started_at: '2026-08-15T10:00:00Z', duration_ms: 12, logs: [], error: null },
      { id: 'r2', bot_id: 'other', status: 'error', started_at: '2026-08-15T10:01:00Z', duration_ms: 9, logs: [], error: 'boom' }
    ]
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: 'bot-1' }, slots })
    const runs = wrapper.findAll('button').find((b) => (b.attributes('aria-label') || b.text()) === 'Runs')
    await runs!.trigger('click')
    expect(wrapper.text()).toContain('12ms')
    // The fleet's run feed is shared state; a workbench that forgot to filter would show
    // another bot's history under this bot's name.
    expect(wrapper.text()).not.toContain('9ms')
  })

  it('says there is nothing to show rather than an empty list', async () => {
    runsState.value = []
    const wrapper = await mountSuspended(BotWorkbench, { props: { botId: 'bot-1' }, slots })
    const runs = wrapper.findAll('button').find((b) => (b.attributes('aria-label') || b.text()) === 'Runs')
    await runs!.trigger('click')
    expect(wrapper.text()).toContain('No runs yet')
  })
})
