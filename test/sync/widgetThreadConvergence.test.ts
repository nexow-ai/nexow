// @vitest-environment node
//
// What two devices editing one widget must agree about, exercised through the public
// store surface (~/widgets/db) so the cloud dispatch is part of what is under test.
//
// The split into head + per-version + per-message docs makes concurrent APPENDS lossless
// by construction — different doc ids, no merge. It does not make them ORDERED, and two
// things were getting that wrong:
//
//  * `seq` came from the caller's array index. A device holding a stale five-turn thread
//    ([m1, m2]) that appended a turn stamped it seq 2, colliding with the m3 it had never
//    seen — so every device assembled the new turn spliced into the middle of a
//    conversation it came after. Nothing was lost; the transcript simply stopped being
//    the conversation that happened.
//  * The active-version pointer lives on the head alone. Versions flush on a 400ms tier
//    and the head on 1000ms, so a second device routinely holds versions with no head to
//    point at one — and a widget with no active version renders as an empty box,
//    indistinguishable from one that was never built.
//
// The harness mirrors test/sync/cloudDb.ts: cloud mode, a stubbed session user, a null
// client so nothing ever leaves the process.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { cacheDelete, __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { __resetCloudDb } from '~/sync/cloudDb'
import {
  addVersion,
  getActiveVersion,
  getWidgetRecord,
  setActiveVersion,
  setWidgetChat,
  type WidgetChatMessage
} from '~/widgets/db'

const user = ref<{ sub?: string; id?: string } | null>(null)
const BASE_MS = new Date('2026-08-02T00:00:00.000Z').getTime()
let now = BASE_MS

function tick(ms = 1): void {
  now += ms
  vi.setSystemTime(now)
}

function msg(id: string, over: Partial<WidgetChatMessage> = {}): WidgetChatMessage {
  return { id, role: 'user', content: `text ${id}`, ...over }
}

/** The thread as every device would assemble it from the replicated docs. */
async function threadOf(widgetId: string): Promise<string[]> {
  return ((await getWidgetRecord(widgetId))?.chat ?? []).map((m) => m.id)
}

beforeEach(() => {
  vi.useFakeTimers()
  now = BASE_MS
  vi.setSystemTime(now)
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  user.value = { sub: 'convergence-user' }
  setSyncSession(null as unknown as SupabaseClient, user)
  setStorageMode('cloud')
})

afterEach(() => {
  setStorageMode('local')
  __resetDocCache()
  __resetOutbox()
  __resetCloudDb()
  vi.useRealTimers()
})

describe('thread ordering across devices', () => {
  it('appends a stale device\'s new turn AFTER the turns it never saw', async () => {
    // Device A builds the whole thread.
    await setWidgetChat('w1', [msg('m1'), msg('m2'), msg('m3'), msg('m4'), msg('m5')])
    expect(await threadOf('w1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5'])

    // Device B has only the first two turns and sends a sixth. Its view of the thread is
    // partial, which is exactly the situation the index-based seq got wrong.
    await setWidgetChat('w1', [msg('m1'), msg('m2'), msg('m6')])

    expect(await threadOf('w1')).toEqual(['m1', 'm2', 'm3', 'm4', 'm5', 'm6'])
  })

  it('keeps two devices appending concurrently in a deterministic, complete order', async () => {
    await setWidgetChat('w2', [msg('m1'), msg('m2')])
    // Both devices append off the same base, neither having seen the other's turn.
    await setWidgetChat('w2', [msg('m1'), msg('m2'), msg('a1')])
    await setWidgetChat('w2', [msg('m1'), msg('m2'), msg('b1')])

    const thread = await threadOf('w2')
    // Nothing is lost, and the shared prefix stays put.
    expect(thread).toHaveLength(4)
    expect(thread.slice(0, 2)).toEqual(['m1', 'm2'])
    expect(thread.slice(2).sort()).toEqual(['a1', 'b1'])
    // Deterministic: assembling again gives the identical order on every device.
    expect(await threadOf('w2')).toEqual(thread)
  })

  it('does not renumber a settled turn when it is rewritten in place', async () => {
    await setWidgetChat('w3', [msg('m1'), msg('m2'), msg('m3')])
    // A turn settles later (streaming finished, a version got linked) — same id, new body.
    await setWidgetChat('w3', [msg('m1'), msg('m2', { content: 'settled', builtVersion: true }), msg('m3')])

    expect(await threadOf('w3')).toEqual(['m1', 'm2', 'm3'])
    const rec = await getWidgetRecord('w3')
    expect(rec!.chat![1]).toMatchObject({ id: 'm2', content: 'settled', builtVersion: true })
  })

  it('lets a replace re-order the thread, because there the caller IS the whole thread', async () => {
    await setWidgetChat('w4', [msg('m1'), msg('m2'), msg('m3')])
    // Retry / edit-last-prompt: everything from the failed turn on is dropped deliberately.
    await setWidgetChat('w4', [msg('m1')], { replace: true })
    expect(await threadOf('w4')).toEqual(['m1'])
    // …and the rebuilt tail lands in the caller's order, not stamped past the tombstones.
    await setWidgetChat('w4', [msg('m1'), msg('m9')], { replace: true })
    expect(await threadOf('w4')).toEqual(['m1', 'm9'])
  })

  it('still merges rather than deletes: a turn absent from a stale caller survives', async () => {
    await setWidgetChat('w5', [msg('m1'), msg('m2'), msg('m3')])
    await setWidgetChat('w5', [msg('m1')])
    expect(await threadOf('w5')).toEqual(['m1', 'm2', 'm3'])
  })
})

describe('a widget whose head is missing or stale', () => {
  it('still resolves an active version from the versions it holds', async () => {
    await addVersion('h1', { prompt: 'p1', code: 'c1' })
    tick()
    const v2 = await addVersion('h1', { prompt: 'p2', code: 'c2' })

    // Simulate the head never having landed (lost write / not yet replicated) while the
    // version docs are present. Before the fallback this read as "no code at all".
    cacheDelete('widget', 'h1')

    const rec = await getWidgetRecord('h1')
    expect(rec!.versions).toHaveLength(2)
    expect(rec!.activeVersionId).toBe(v2.id)
    expect((await getActiveVersion('h1'))!.code).toBe('c2')
  })

  it('honours a real rollback rather than always snapping to the newest version', async () => {
    const v1 = await addVersion('h2', { prompt: 'p1', code: 'c1' })
    tick()
    await addVersion('h2', { prompt: 'p2', code: 'c2' })
    await setActiveVersion('h2', v1.id)

    // The head names a version that exists, so the fallback must not override it.
    expect((await getWidgetRecord('h2'))!.activeVersionId).toBe(v1.id)
    expect((await getActiveVersion('h2'))!.code).toBe('c1')
  })

  it('reports no active version for a chat-only widget, which has nothing to point at', async () => {
    await setWidgetChat('h3', [msg('m1')])
    const rec = await getWidgetRecord('h3')
    expect(rec!.versions).toEqual([])
    expect(rec!.activeVersionId).toBeNull()
  })
})
