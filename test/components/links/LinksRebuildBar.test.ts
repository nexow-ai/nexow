// The staging bar's actual job: build a sane default instruction, let the user edit
// it, and on Rebuild — pin any un-pinned connections, fire ONE useWidgetChat().send()
// covering everything staged, and only persist WidgetAttachment rows once that send
// actually lands a version (a failed/aborted rebuild must leave "My wiring" untouched).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { flushPromises } from '@vue/test-utils'
import LinksRebuildBar from '~/components/links/LinksRebuildBar.vue'
import type { StagedAttachment } from '~/widgets/db/attachmentDb'

const prefsRef = ref<{ venueIds: string[] }>({ venueIds: [] })
const toggleVenue = vi.fn((id: string) => {
  prefsRef.value = {
    venueIds: prefsRef.value.venueIds.includes(id)
      ? prefsRef.value.venueIds.filter((v) => v !== id)
      : [...prefsRef.value.venueIds, id]
  }
})
vi.mock('~/composables/widgets/useWidgetChatPrefs', () => ({
  useWidgetChatPrefs: () => ({ prefs: prefsRef, toggleVenue })
}))

const sending = ref(false)
// The rebuild turn runs in the Prompt tab's thread, off screen from this bar: it needs
// `stop` (a paid turn must be abortable from where it was started) and `error` (a
// failure would otherwise just look like nothing happening).
const chatError = ref<string | null>(null)
const stop = vi.fn()
const send = vi.fn<() => Promise<{ builtVersion: boolean } | null>>(async () => ({ builtVersion: true }))
vi.mock('~/composables/widgets/useWidgetChat', () => ({
  useWidgetChat: () => ({ sending, send, stop, error: chatError })
}))

const createAttachment = vi.fn(async () => {})
vi.mock('~/composables/links/useWidgetAttachments', () => ({
  useWidgetAttachments: () => ({ create: createAttachment })
}))

function mount(staged: StagedAttachment[]) {
  return mountSuspended(LinksRebuildBar, { props: { widgetId: 'w1', staged } })
}

// By label, not by position: a Stop button appears beside Rebuild mid-turn, so "the
// first UButton" stops being the one under test exactly when `sending` is true.
const buttonLabelled = (w: Awaited<ReturnType<typeof mount>>, label: string) =>
  w.findAllComponents({ name: 'UButton' }).find((b) => b.props('label') === label)!
const rebuildButton = (w: Awaited<ReturnType<typeof mount>>) => buttonLabelled(w, 'Rebuild widget')

beforeEach(() => {
  prefsRef.value = { venueIds: [] }
  sending.value = false
  chatError.value = null
  vi.clearAllMocks()
})

describe('LinksRebuildBar', () => {
  it('seeds the instruction from staged connections and bots/agents', async () => {
    const wrapper = await mount([
      { kind: 'connection', targetId: 'binance', label: 'Binance' },
      { kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }
    ])
    const value = (wrapper.find('textarea').element as HTMLTextAreaElement).value

    expect(value).toContain('Binance')
    expect(value).toContain('Price Alert')
  })

  it('removes a staged chip', async () => {
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])
    await wrapper.find('button[aria-label="Remove"]').trigger('click')

    expect(wrapper.emitted('remove')).toEqual([[0]])
  })

  it('disables Rebuild while the widget is already generating', async () => {
    sending.value = true
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])

    expect(rebuildButton(wrapper).props('disabled')).toBe(true)
  })

  it('pins un-pinned connections, sends the instruction, and persists attachments on success', async () => {
    const wrapper = await mount([
      { kind: 'connection', targetId: 'binance', label: 'Binance' },
      { kind: 'agent', targetId: 'agent-1', label: 'Research' }
    ])
    await rebuildButton(wrapper).trigger('click')
    await flushPromises()

    expect(toggleVenue).toHaveBeenCalledWith('binance')
    expect(send).toHaveBeenCalledTimes(1)
    expect(createAttachment).toHaveBeenCalledWith({ widgetId: 'w1', kind: 'connection', targetId: 'binance', label: 'Binance' })
    expect(createAttachment).toHaveBeenCalledWith({ widgetId: 'w1', kind: 'agent', targetId: 'agent-1', label: 'Research' })
    expect(wrapper.emitted('rebuilt')).toHaveLength(1)
  })

  it('does not re-pin a connection that is already pinned', async () => {
    prefsRef.value = { venueIds: ['binance'] }
    const wrapper = await mount([{ kind: 'connection', targetId: 'binance', label: 'Binance' }])
    await rebuildButton(wrapper).trigger('click')
    await flushPromises()

    expect(toggleVenue).not.toHaveBeenCalled()
  })

  it('does not persist attachments when the rebuild does not land a version', async () => {
    send.mockResolvedValueOnce(null)
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])
    await rebuildButton(wrapper).trigger('click')
    await flushPromises()

    expect(createAttachment).not.toHaveBeenCalled()
    expect(wrapper.emitted('rebuilt')).toBeUndefined()
  })

  // The turn it fires streams into the Prompt tab, which isn't visible from the Links
  // tab — so this bar is the only place the user can see it running or call it off.
  it('offers Stop only while the rebuild is running, and aborts the turn', async () => {
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])
    expect(buttonLabelled(wrapper, 'Stop')).toBeUndefined()

    sending.value = true
    await flushPromises()
    await buttonLabelled(wrapper, 'Stop').trigger('click')

    expect(stop).toHaveBeenCalled()
  })

  it('says the rebuild failed instead of silently going idle', async () => {
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])
    expect(wrapper.text()).not.toContain("didn't finish")

    chatError.value = 'ai_unavailable'
    await flushPromises()

    expect(wrapper.text()).toContain("didn't finish")
  })

  it('hides the failure while a fresh attempt is running', async () => {
    chatError.value = 'ai_unavailable'
    sending.value = true
    const wrapper = await mount([{ kind: 'bot', targetId: 'bot-1', label: 'Price Alert' }])

    expect(wrapper.text()).not.toContain("didn't finish")
  })
})
