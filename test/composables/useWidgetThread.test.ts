// The thread reconcile that makes a widget's conversation visible on ANY device.
//
// This is the seam the cross-device requirement lives on and it previously had no
// executable definition at all: replication tests stopped at the cache/store-ping
// boundary, and component tests started above a mocked useWidgetChat. Nothing asserted
// that a thread written on device A becomes visible on device B.
//
// hydrateWidgetThread is deliberately reachable without a mounted component (that is
// the whole point — the old code could only adopt a remote thread while the chat panel
// was already open), so it is testable directly against the shared per-widget state.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import type { WidgetChatMessage } from '~/widgets/db'

const store = vi.hoisted(() => ({ chat: {} as Record<string, WidgetChatMessage[]> }))

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async (id: string) =>
    store.chat[id] ? { widgetId: id, versions: [], activeVersionId: null, chat: store.chat[id] } : undefined
  ),
  newId: () => `synth-${Math.random().toString(36).slice(2, 8)}`
}))

import {
  BACKGROUND_BUILD_MSG_ID,
  PENDING_OWNERSHIP_TTL_MS,
  decorateThread,
  hydrateWidgetThread,
  settledIds,
  widgetHasThread
} from '~/composables/widgets/useWidgetThread'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'

const user = (id: string, content: string): WidgetChatMessage => ({ id, role: 'user', content })
const asst = (id: string, content: string): WidgetChatMessage => ({ id, role: 'assistant', content })

let n = 0
const wid = () => `w-${n++}`

describe('decorateThread', () => {
  it('settles stored flags and leaves an answered thread alone', () => {
    const out = decorateThread([user('u1', 'hi'), asst('a1', 'built it')], { building: false })
    expect(out).toHaveLength(2)
    expect(out.every((m) => m.pending === false)).toBe(true)
  })

  it('a thread ending on a user turn with a live build gets a building bubble', () => {
    const out = decorateThread([user('u1', 'hi')], { building: true })
    expect(out).toHaveLength(2)
    expect(out[1]!.id).toBe(BACKGROUND_BUILD_MSG_ID)
    expect(out[1]!.pending).toBe(true)
  })

  it('a thread ending on a user turn with NO build gets a retryable interrupted card', () => {
    const out = decorateThread([user('u1', 'hi')], { building: false })
    expect(out).toHaveLength(2)
    expect(out[1]).toMatchObject({ error: true, retryable: true, interrupted: true, pending: false })
  })

  // The generic card blames a closed page. When the job row says otherwise — a turn
  // that ran past its time limit — that is what the user needs to read, because it is
  // the only version of the story they can act on.
  it('carries the build failure reason onto the interrupted card', () => {
    const out = decorateThread([{ ...user('u1', 'hi'), at: 1000 }], {
      building: false,
      failure: { reason: 'did not finish inside the time limit', at: 2000 }
    })
    expect(out[1]).toMatchObject({ interrupted: true, reason: 'did not finish inside the time limit' })
  })

  // The AI account Nexow pays with ran dry: the card is the provider card (nothing charged,
  // try again or use your own key), never the raw 402 JSON whose "your available credits"
  // reads as the user's own.
  it('turns a provider failure into the provider card, not a raw reason', () => {
    const out = decorateThread([{ ...user('u1', 'hi'), at: 1000 }], {
      building: false,
      failure: { reason: '', aiUnavailable: true, at: 2000 }
    })
    expect(out[1]).toMatchObject({ interrupted: true, aiUnavailable: true })
    expect(out[1]!.reason).toBeUndefined()
  })

  it('ignores a failure that predates the turn it would explain', () => {
    const out = decorateThread([{ ...user('u1', 'hi'), at: 5000 }], {
      building: false,
      failure: { reason: 'some older build died', at: 2000 }
    })
    expect(out[1]!.interrupted).toBe(true)
    expect(out[1]!.reason).toBeUndefined()
  })

  it('settledIds ignores transients so a tail flip is not mistaken for a new turn', () => {
    const stored = [user('u1', 'hi')]
    const building = decorateThread(stored, { building: true })
    const interrupted = decorateThread(stored, { building: false })
    expect(settledIds(building)).toBe(settledIds(interrupted))
    expect(settledIds(building)).toBe('u1')
  })
})

describe('hydrateWidgetThread', () => {
  beforeEach(() => {
    store.chat = {}
    useWidgetBuildState().value = {}
    vi.useRealTimers()
  })

  it('adopts a stored thread into an empty in-memory thread (device B, first pull)', async () => {
    const id = wid()
    store.chat[id] = [user('u1', 'a BTC chart'), asst('a1', 'which exchange?')]

    expect(await hydrateWidgetThread(id)).toBe(true)
    expect(useWidgetGeneration(id).chatMessages.value.map((m) => m.content))
      .toEqual(['a BTC chart', 'which exchange?'])
  })

  it('is a no-op when there is nothing stored and nothing in memory', async () => {
    const id = wid()
    expect(await hydrateWidgetThread(id)).toBe(false)
    expect(useWidgetGeneration(id).chatMessages.value).toEqual([])
  })

  it('adopts turns another device settled while this one held a stale copy', async () => {
    const id = wid()
    const gen = useWidgetGeneration(id)
    gen.chatMessages.value = [user('u1', 'a BTC chart')]
    // The peer answered and built.
    store.chat[id] = [user('u1', 'a BTC chart'), asst('a1', 'done'), user('u2', 'add volume')]

    expect(await hydrateWidgetThread(id)).toBe(true)
    expect(gen.chatMessages.value.map((m) => m.content)).toContain('add volume')
  })

  it('does NOT touch the thread while a local turn is live', async () => {
    const id = wid()
    const gen = useWidgetGeneration(id)
    gen.generating.value = true
    gen.chatMessages.value = [user('u1', 'mine')]
    store.chat[id] = [user('x1', 'theirs')]

    expect(await hydrateWidgetThread(id)).toBe(false)
    expect(gen.chatMessages.value.map((m) => m.content)).toEqual(['mine'])
    gen.generating.value = false
  })

  it('does NOT adopt while a fresh pending placeholder owns the thread', async () => {
    const id = wid()
    const gen = useWidgetGeneration(id)
    gen.chatMessages.value = [
      user('u1', 'mine'),
      { id: 'a1', role: 'assistant', content: '', pending: true, pendingSince: Date.now() }
    ]
    store.chat[id] = [user('x1', 'theirs')]

    expect(await hydrateWidgetThread(id)).toBe(false)
    expect(gen.chatMessages.value[0]!.content).toBe('mine')
  })

  // Regression: an abandoned placeholder (its turn threw, or its composable was torn
  // down mid-flight) used to own the thread FOREVER, so no ping, remote update or
  // reconcile could ever repair that widget's panel again for the rest of the session.
  it('DOES adopt once an abandoned pending placeholder has expired', async () => {
    const id = wid()
    const gen = useWidgetGeneration(id)
    gen.chatMessages.value = [
      user('u1', 'mine'),
      {
        id: 'a1',
        role: 'assistant',
        content: '',
        pending: true,
        pendingSince: Date.now() - PENDING_OWNERSHIP_TTL_MS - 1000
      }
    ]
    store.chat[id] = [user('x1', 'theirs'), asst('x2', 'answer')]

    expect(await hydrateWidgetThread(id)).toBe(true)
    expect(gen.chatMessages.value.map((m) => m.content)).toEqual(['theirs', 'answer'])
  })

  it('flips the tail to a building bubble when a peer build appears', async () => {
    const id = wid()
    const gen = useWidgetGeneration(id)
    store.chat[id] = [user('u1', 'build me a chart')]

    // First pull: no job known yet → interrupted card.
    await hydrateWidgetThread(id)
    expect(gen.chatMessages.value[1]).toMatchObject({ interrupted: true })

    // The build-job mirror now reports a run in flight (started on another device).
    useWidgetBuildState().value = {
      [id]: { jobId: 'j1', status: 'running', phase: null, updatedAt: Date.now() }
    }
    expect(await hydrateWidgetThread(id)).toBe(true)
    expect(gen.chatMessages.value[1]!.id).toBe(BACKGROUND_BUILD_MSG_ID)
  })

  it('flips a building bubble back to interrupted when the job settles with no result', async () => {
    const id = wid()
    const gen = useWidgetGeneration(id)
    store.chat[id] = [user('u1', 'build me a chart')]
    useWidgetBuildState().value = {
      [id]: { jobId: 'j1', status: 'running', phase: null, updatedAt: Date.now() }
    }
    await hydrateWidgetThread(id)
    expect(gen.chatMessages.value[1]!.id).toBe(BACKGROUND_BUILD_MSG_ID)

    useWidgetBuildState().value = {}
    expect(await hydrateWidgetThread(id)).toBe(true)
    expect(gen.chatMessages.value[1]).toMatchObject({ interrupted: true, retryable: true })
  })

  it('is idempotent — a repeated ping reports no change', async () => {
    const id = wid()
    store.chat[id] = [user('u1', 'hi'), asst('a1', 'there')]
    expect(await hydrateWidgetThread(id)).toBe(true)
    expect(await hydrateWidgetThread(id)).toBe(false)
    expect(await hydrateWidgetThread(id)).toBe(false)
  })
})

describe('widgetHasThread', () => {
  beforeEach(() => {
    useWidgetBuildState().value = {}
  })

  it('is true for a thread in memory or a build running anywhere', () => {
    const a = wid()
    const b = wid()
    const c = wid()
    useWidgetGeneration(a).chatMessages.value = [user('u1', 'hi')]
    useWidgetBuildState().value = {
      [b]: { jobId: 'j', status: 'queued', phase: null, updatedAt: 1 }
    }
    expect(widgetHasThread(a)).toBe(true)
    expect(widgetHasThread(b)).toBe(true)
    expect(widgetHasThread(c)).toBe(false)
  })
})
