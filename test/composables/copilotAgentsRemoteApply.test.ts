// Copilot threads, agents and agent memory arriving from somewhere else.
//
// All three replicate as user_docs and all three register a collection applier, but
// nothing covered the appliers themselves — and an applier is the leg that fails
// quietly: the row lands in the doc cache, the panel keeps rendering the list it read
// on mount, and it looks exactly like sync being off.
//
// Real modules throughout (cloud-mode copilotDb / agentDb reading the doc cache), real
// appliers — the ones the composables register on first call — reached through
// applyRemoteRows, which is what a delta pull calls.

import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import type { DocRow } from '~/sync/docTypes'
import type { CopilotConversation } from '~/copilot/copilotTypes'
import type { Agent } from '~/agents/contract'
import { applyRemoteRows } from '~/sync/replicator'
import { __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import { setStorageMode } from '~/sync/mode'
import { useCopilot } from '~/composables/copilot/useCopilot'
import { useAgents } from '~/composables/agents/useAgents'
import { useAgentMemory } from '~/composables/agents/useAgentMemory'
import { makeAgent } from '~/agents/contract'

let clock = 0

function stamp(): string {
  clock += 1
  return new Date(Date.parse('2026-07-29T00:00:00.000Z') + clock * 1000).toISOString()
}

/** A row as another device's write left it (foreign origin — our own would only
 *  advance the watermark). */
function row(collection: DocRow['collection'], docId: string, data: unknown): DocRow {
  return { collection, docId, data, deleted: false, origin: 'peer-dev:1', updatedAt: stamp() }
}

function conversation(id: string, title: string, texts: string[]): CopilotConversation {
  return {
    id,
    title,
    createdAt: 1,
    updatedAt: clock + 1,
    // Real messages carry their text in `parts`; there is no `message.text`. The
    // fixture used to invent one and cast the mismatch away, so these tests were
    // merging a message shape the app never produces.
    messages: texts.map((text, i) => ({
      id: `${id}-m${i}`,
      role: i % 2 ? 'assistant' : 'user',
      parts: [{ type: 'text', text }]
    })) as CopilotConversation['messages']
  }
}

/** The text a turn carries, read the way the app reads it. */
function textOf(m: CopilotConversation['messages'][number]): string {
  return (m.parts ?? [])
    .map((p) => (p.type === 'text' ? p.text : ''))
    .join('')
}

/** Appliers are fire-and-forget by design (never block a pull). */
function flush() {
  return new Promise((r) => setTimeout(r, 20))
}

beforeEach(() => {
  __resetDocCache()
  __resetOutbox()
  setStorageMode('cloud')
  clock = 0
})

afterEach(() => {
  setStorageMode('local')
})

describe('Copilot threads from another device', () => {
  it('a peer\'s new thread joins the History list', async () => {
    const copilot = useCopilot()
    await flush() // the composable hydrates its history on creation

    applyRemoteRows([row('copilot', 'c1', conversation('c1', 'Ideas for the ticker', ['hi']))])
    await flush()

    expect(copilot.conversations.value.map((c) => c.id)).toContain('c1')
    expect(copilot.conversations.value.find((c) => c.id === 'c1')?.title).toBe('Ideas for the ticker')
  })

  it('the OPEN thread adopts turns appended elsewhere', async () => {
    const copilot = useCopilot()
    applyRemoteRows([row('copilot', 'c2', conversation('c2', 'Shared thread', ['first']))])
    await flush()

    await copilot.openConversation('c2')
    await flush()
    const before = copilot.messages.value.map(textOf)
    expect(before).toEqual(['first'])

    // The phone answers in the same thread.
    applyRemoteRows([row('copilot', 'c2', conversation('c2', 'Shared thread', ['first', 'and a reply']))])
    await flush()

    expect(copilot.messages.value.map(textOf)).toEqual(['first', 'and a reply'])
  })

  it('a remote DELETE of the open thread leaves the transcript on screen', async () => {
    const copilot = useCopilot()
    applyRemoteRows([row('copilot', 'c3', conversation('c3', 'Doomed', ['keep me']))])
    await flush()
    await copilot.openConversation('c3')
    await flush()

    clock += 1
    applyRemoteRows([
      { collection: 'copilot', docId: 'c3', data: null, deleted: true, origin: 'peer-dev:1', updatedAt: stamp() }
    ])
    await flush()

    // Dropped from History, but nothing the user is reading is destroyed — it just
    // becomes an unsaved working copy.
    expect(copilot.conversations.value.map((c) => c.id)).not.toContain('c3')
    expect(copilot.messages.value.map(textOf)).toEqual(['keep me'])
  })
})

describe('agents from another device', () => {
  it('a peer\'s agent edit reloads an already-loaded list', async () => {
    const store = useAgents()
    const a1 = makeAgent('a1', 'Watcher', 0, 1)
    applyRemoteRows([row('agent', 'a1', a1)])
    await store.load() // the panel is open
    expect(store.agents.value.map((a) => a.name)).toEqual(['Watcher'])

    applyRemoteRows([row('agent', 'a1', { ...a1, name: 'Renamed on the laptop' })])
    await flush()
    expect(store.agents.value.map((a) => a.name)).toEqual(['Renamed on the laptop'])

    // …and a brand-new agent appears too.
    applyRemoteRows([row('agent', 'a2', makeAgent('a2', 'Second', 1, 2))])
    await flush()
    expect(store.agents.value.map((a) => a.id).sort()).toEqual(['a1', 'a2'])
  })
})

describe('agent memory written by a deployed run', () => {
  it('refreshes a memory the drawer is showing, and ignores one it is not', async () => {
    const memory = useAgentMemory()
    applyRemoteRows([row('agent-memory', 'a1', { id: 'a1', text: 'seen once', updatedAt: 1 })])
    // The drawer is open on a1: that read is what puts it in the reactive cache.
    expect(await memory.readMemory('a1')).toBe('seen once')

    // The scheduled run on the server appends to it.
    applyRemoteRows([row('agent-memory', 'a1', { id: 'a1', text: 'seen once\nand again', updatedAt: 2 })])
    await flush()
    expect(memory.memoryFor('a1')).toBe('seen once\nand again')

    // An agent nobody is looking at costs nothing — no cache entry, no read.
    applyRemoteRows([row('agent-memory', 'a9', { id: 'a9', text: 'unwatched', updatedAt: 3 })])
    await flush()
    expect(memory.memoryFor('a9')).toBe('')
  })
})
