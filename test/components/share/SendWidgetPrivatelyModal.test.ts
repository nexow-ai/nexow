// "Send privately" offers exactly the people the viewer may message (they follow
// the viewer, not blocked), sends to the one picked, and opens that thread so the
// sender sees the card land — or says, in words, why it could not be sent.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import { flushPromises } from '@vue/test-utils'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import SendWidgetPrivatelyModal from '~/components/share/SendWidgetPrivatelyModal.vue'
import { SendWidgetError, sendPrivatelyState } from '~/composables/share/useSendWidgetPrivately'

const person = (id: string, over: Record<string, unknown> = {}) => ({
  id,
  username: id,
  display_name: id[0]!.toUpperCase() + id.slice(1),
  avatar_url: null,
  followedByViewer: false,
  followsViewer: true,
  ...over
})

const state = vi.hoisted(() => ({
  send: vi.fn(),
  openMessagesWith: vi.fn(),
  followers: [] as unknown[],
  blocked: [] as unknown[],
  record: null as unknown
}))

vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  getWidgetRecord: async () => state.record
}))

mockNuxtImport('useCommunityFriends', () => () => ({
  followers: ref(state.followers),
  blocked: ref(state.blocked),
  loadFollowers: async () => {},
  loadBlocked: async () => {}
}))
mockNuxtImport('usePrivateWidgetSender', () => () => ({ send: state.send }))
mockNuxtImport('useMessagesPopup', () => () => ({ openMessagesWith: state.openMessagesWith }))

let mounted: { unmount: () => void } | null = null

async function mount() {
  mounted = await mountSuspended(SendWidgetPrivatelyModal)
  await flushPromises()
}

function rows(): HTMLButtonElement[] {
  return Array.from(document.body.querySelectorAll<HTMLButtonElement>('button[aria-label^="Send to"]'))
}

describe('ShareSendWidgetPrivatelyModal', () => {
  beforeEach(() => {
    state.send.mockReset()
    state.openMessagesWith.mockReset()
    state.followers = [person('bob'), person('carol'), person('dave', { followsViewer: false })]
    state.blocked = [person('carol')]
    state.record = { id: 'w1', versions: [], origin: null }
    const { target, open } = sendPrivatelyState()
    target.value = { id: 'w1', title: 'Revenue monitor' }
    open.value = true
  })

  afterEach(async () => {
    // Close first, so the teleported panel unmounts through Vue rather than
    // having its DOM pulled out from under it.
    sendPrivatelyState().open.value = false
    await flushPromises()
    mounted?.unmount()
    mounted = null
  })

  it('lists only people who may receive it', async () => {
    await mount()
    expect(document.body.textContent).toContain('Send “Revenue monitor” privately')
    expect(rows().map((b) => b.getAttribute('aria-label'))).toEqual(['Send to Bob'])
  })

  it('sends the widget, then opens the conversation', async () => {
    state.send.mockResolvedValue('share-1')
    await mount()
    rows()[0]!.click()
    await flushPromises()
    expect(state.send).toHaveBeenCalledWith({ recipientId: 'bob', widgetId: 'w1', title: 'Revenue monitor' })
    expect(state.openMessagesWith).toHaveBeenCalledWith(expect.objectContaining({ id: 'bob' }))
    expect(sendPrivatelyState().open.value).toBe(false)
  })

  it('stays open when the server refuses', async () => {
    state.send.mockRejectedValue(new SendWidgetError('notFollower'))
    await mount()
    rows()[0]!.click()
    await flushPromises()
    expect(state.openMessagesWith).not.toHaveBeenCalled()
    expect(sendPrivatelyState().open.value).toBe(true)
  })

  it('refuses a widget installed compiled, as the share dialog does', async () => {
    state.record = { id: 'w1', versions: [], origin: { compiled: true } }
    await mount()
    expect(document.body.textContent).toContain('installed compiled')
    expect(rows()).toEqual([])
  })
})
