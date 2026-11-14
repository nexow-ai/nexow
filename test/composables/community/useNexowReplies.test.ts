// @vitest-environment nuxt
//
// useNexowReplies is live only while @nexow is writing. A thread with nothing in
// flight opens no Realtime channel and runs no poll; a queued or running job opens
// both, and they close once it settles, when the thread unmounts, or when a load
// resolves after the thread has already gone.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { useNexowReplies, type NexowReplyRow } from '~/composables/community/useNexowReplies'

type Handler = (payload: { eventType: string, new?: unknown }) => void

const state = {
  rows: [] as NexowReplyRow[],
  handlers: [] as Handler[],
  loads: 0
}

const client = {
  from: vi.fn(() => ({
    select: () => ({
      eq: () => {
        state.loads++
        return Promise.resolve({ data: state.rows, error: null })
      }
    })
  })),
  channel: vi.fn(() => {
    const ch: Record<string, unknown> = {
      on(_type: string, _filter: unknown, handler: Handler) {
        state.handlers.push(handler)
        return ch
      },
      subscribe: () => ch
    }
    return ch
  }),
  removeChannel: vi.fn(async () => 'ok'),
  rpc: vi.fn(async () => ({ data: true, error: null }))
}

mockNuxtImport('useSupabaseClient', () => () => client)

function job(over: Partial<NexowReplyRow> = {}): NexowReplyRow {
  return {
    id: 'j1',
    post_id: 'p1',
    source_comment_id: 'c1',
    requester_id: 'asker',
    status: 'queued',
    error_code: null,
    manual_retries: 0,
    reply_comment_id: null,
    created_at: new Date().toISOString(),
    ...over
  }
}

async function mountReplies() {
  let api!: ReturnType<typeof useNexowReplies>
  const wrapper = await mountSuspended(defineComponent({
    setup() {
      api = useNexowReplies('p1')
      return () => h('div')
    }
  }))
  return { api, wrapper }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

describe('useNexowReplies', () => {
  beforeEach(() => {
    state.rows = []
    state.handlers = []
    state.loads = 0
    vi.clearAllMocks()
    vi.stubGlobal('$fetch', vi.fn(async () => ({})))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens nothing for a thread with no job in flight', async () => {
    state.rows = [job({ status: 'done', reply_comment_id: 'r1' })]
    const { api } = await mountReplies()

    api.start()
    await api.load()

    expect(api.writing.value).toBe(false)
    expect(client.channel).not.toHaveBeenCalled()
  })

  it('goes live while a job is written and closes once it is done', async () => {
    state.rows = [job({ status: 'queued' })]
    const { api } = await mountReplies()

    api.start()
    await api.load()

    expect(api.writing.value).toBe(true)
    expect(client.channel).toHaveBeenCalledTimes(1)

    // The reply landed: the realtime update settles the job.
    state.handlers[0]!({ eventType: 'UPDATE', new: job({ status: 'done', reply_comment_id: 'r1' }) })

    expect(api.writing.value).toBe(false)
    expect(client.removeChannel).toHaveBeenCalledTimes(1)
  })

  it('re-reads every few seconds only while writing', async () => {
    vi.useFakeTimers()
    state.rows = [job({ status: 'running' })]
    const { api } = await mountReplies()

    api.start()
    await api.load()
    const afterFirst = state.loads

    await vi.advanceTimersByTimeAsync(8000)
    expect(state.loads).toBe(afterFirst + 1)

    // The poll sees the job finished: no more reads.
    state.rows = [job({ status: 'done', reply_comment_id: 'r1' })]
    await vi.advanceTimersByTimeAsync(8000)
    const settled = state.loads
    await vi.advanceTimersByTimeAsync(24_000)
    expect(state.loads).toBe(settled)
  })

  it('does not go live before start(), nor after the thread unmounts', async () => {
    state.rows = [job({ status: 'queued' })]
    const { api, wrapper } = await mountReplies()

    // Rows load before the thread says it is on screen: nothing opens yet.
    await api.load()
    expect(client.channel).not.toHaveBeenCalled()

    api.start()
    expect(client.channel).toHaveBeenCalledTimes(1)

    // A load still in flight when the thread goes away must not reopen anything.
    const pending = api.load()
    wrapper.unmount()
    await pending
    await flush()

    expect(client.removeChannel).toHaveBeenCalledTimes(1)
    expect(client.channel).toHaveBeenCalledTimes(1)
  })

  it('opens the channel after the viewer\'s own send called @nexow', async () => {
    const { api } = await mountReplies()
    api.start()
    await api.load()
    expect(client.channel).not.toHaveBeenCalled()

    // The insert's trigger filed the job.
    state.rows = [job({ status: 'queued', requester_id: 'me' })]
    await api.afterSend('@nexow what does this widget do?', { commentId: 'c1' })
    await flush()

    expect(globalThis.$fetch).toHaveBeenCalledWith('/api/nexow/replies/kick', { method: 'POST', body: { commentId: 'c1' } })
    expect(client.channel).toHaveBeenCalledTimes(1)
  })
})
