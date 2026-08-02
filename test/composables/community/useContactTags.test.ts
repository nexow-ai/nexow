// @vitest-environment node
//
// useContactTags: the viewer's private labels on their own contacts.
//
// The store's job is to answer two questions from one small in-memory map —
// "what did I file this person under?" and "who did I file under this tag?" —
// while writing optimistically. So the cases here pin the things that go wrong
// when optimism is unearned: a rejected write must roll the chip back rather
// than leave a tag the server never stored, and an RLS refusal (the pair is no
// longer a mutual follow) must surface as its own error so the UI can say why
// instead of "something went wrong".
//
// The rest guards the singleton's lifecycle. Realtime is REFCOUNTED here — chips
// render in a dozen places at once — so the channel must survive one subscriber
// leaving and close when the last one does, and an account switch must move the
// channel to the new owner without the refcount noticing.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'

type Row = Record<string, unknown>

interface Write {
  table: string
  op: 'insert' | 'delete'
  payload: Row
}

interface Binding {
  config: { event?: string, table?: string, filter?: string }
  handler: () => void
}

const tables: Record<string, Row[]> = {}
const state = {
  writes: [] as Write[],
  writeError: null as { message: string, code?: string } | null,
  selects: {} as Record<string, number>,
  bindings: [] as Binding[],
  channels: [] as string[],
  removed: [] as { name: string }[]
}

function matches(row: Row, filters: Record<string, unknown>): boolean {
  return Object.entries(filters).every(([column, value]) => row[column] === value)
}

function selectChain(table: string) {
  state.selects[table] = (state.selects[table] ?? 0) + 1
  const filters: Record<string, unknown> = {}
  const chain: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return chain },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({
        data: (tables[table] ?? []).filter((row) => matches(row, filters)),
        error: null
      }).then(...args)
  }
  return chain
}

function deleteChain(table: string) {
  const filters: Record<string, unknown> = {}
  const chain: Record<string, unknown> = {
    eq: (column: string, value: unknown) => { filters[column] = value; return chain },
    then: (...args: Parameters<Promise<unknown>['then']>) => {
      if (!state.writeError) {
        state.writes.push({ table, op: 'delete', payload: { ...filters } })
        tables[table] = (tables[table] ?? []).filter((row) => !matches(row, filters))
      }
      return Promise.resolve({ error: state.writeError }).then(...args)
    }
  }
  return chain
}

const client = {
  from: vi.fn((table: string) => ({
    select: (_columns?: string) => selectChain(table),
    insert: (row: Row) => {
      if (!state.writeError) {
        state.writes.push({ table, op: 'insert', payload: row })
        ;(tables[table] ??= []).push({ created_at: '2026-08-01T00:00:00Z', ...row })
      }
      return Promise.resolve({ error: state.writeError })
    },
    delete: () => deleteChain(table)
  })),
  channel: vi.fn((name: string) => {
    state.channels.push(name)
    const ch: Record<string, unknown> = {
      name,
      on: (_event: string, config: Binding['config'], handler: Binding['handler']) => {
        state.bindings.push({ config, handler })
        return ch
      },
      subscribe: () => ch
    }
    return ch
  }),
  removeChannel: vi.fn((ch: { name: string }) => { state.removed.push(ch) })
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

const userId: Ref<string | null> = ref('viewer-1')
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId })
}))

async function tagStore() {
  const { useContactTags } = await import('~/composables/community/useContactTags')
  return useContactTags()
}

function tag(contactId: string, slug: string, owner = 'viewer-1'): Row {
  return { owner_id: owner, contact_id: contactId, tag: slug, created_at: '2026-08-01T00:00:00Z' }
}

describe('useContactTags', () => {
  beforeEach(async () => {
    for (const key of Object.keys(tables)) delete tables[key]
    tables.profile_contact_tags = []
    state.writes = []
    state.writeError = null
    state.selects = {}
    state.bindings = []
    state.channels = []
    state.removed = []
    vi.clearAllMocks()
    userId.value = 'viewer-1'

    // Module singleton: hard-reset it (this also zeroes the realtime refcount).
    const store = await tagStore()
    store.reset()
    state.removed = []
    state.channels = []
  })

  it('loads the owner\'s rows into a per-contact map, registry-ordered', async () => {
    tables.profile_contact_tags = [
      tag('u1', 'work'),
      tag('u1', 'friend'),
      tag('u2', 'family'),
      // Another account's labels are invisible to this viewer (RLS server-side;
      // the owner filter is what makes the fake honest about that here).
      tag('u3', 'friend', 'someone-else')
    ]
    const store = await tagStore()

    await store.load()

    expect(store.tagsByContact.value).toEqual({ u1: ['friend', 'work'], u2: ['family'] })
    expect(store.tagsFor('u1')).toEqual(['friend', 'work'])
    expect(store.tagsFor('nobody')).toEqual([])
    expect(store.hasTag('u1', 'friend')).toBe(true)
    expect(store.hasTag('u1', 'family')).toBe(false)
  })

  it('derives the filter row from tags actually IN USE, with a count each', async () => {
    tables.profile_contact_tags = [tag('u1', 'work'), tag('u2', 'work'), tag('u3', 'friend')]
    const store = await tagStore()

    await store.load()

    // Registry order, not insertion order — friend leads even though work loaded first.
    expect(store.usedTags.value).toEqual(['friend', 'work'])
    expect(store.countsByTag.value).toEqual({ friend: 1, work: 2 })
    expect(store.contactIdsWithTag('work').sort()).toEqual(['u1', 'u2'])
    // A registry tag nobody wears is NOT offered: it could only return an empty feed.
    expect(store.usedTags.value).not.toContain('family')
  })

  it('ensureLoaded fetches once, however many chips ask', async () => {
    tables.profile_contact_tags = [tag('u1', 'friend')]
    const store = await tagStore()

    await Promise.all([store.ensureLoaded(), store.ensureLoaded(), store.ensureLoaded()])
    await store.ensureLoaded()

    expect(state.selects.profile_contact_tags).toBe(1)
    expect(store.loaded.value).toBe(true)
  })

  it('addTag writes the owner-scoped row and shows the chip before the round trip', async () => {
    const store = await tagStore()

    const pending = store.addTag('u1', 'friend')
    // Optimistic: the chip is already there while the insert is in flight.
    expect(store.tagsFor('u1')).toEqual(['friend'])
    expect(await pending).toEqual({})

    expect(state.writes).toEqual([{
      table: 'profile_contact_tags',
      op: 'insert',
      payload: { owner_id: 'viewer-1', contact_id: 'u1', tag: 'friend' }
    }])
  })

  it('rolls the chip back when the write is rejected', async () => {
    const store = await tagStore()
    await store.addTag('u1', 'friend')
    state.writeError = { message: 'nope' }

    expect(await store.addTag('u1', 'work')).toEqual({ error: 'failed' })
    expect(store.tagsFor('u1')).toEqual(['friend'])

    expect(await store.removeTag('u1', 'friend')).toEqual({ error: 'failed' })
    expect(store.tagsFor('u1')).toEqual(['friend'])
  })

  it('reports an RLS refusal as notContact, so the UI can say WHY', async () => {
    const store = await tagStore()
    // 42501 is the only way to earn a refusal here: the pair is not (or is no
    // longer) a mutual follow, which is exactly what the insert policy checks.
    state.writeError = { message: 'new row violates row-level security policy', code: '42501' }

    expect(await store.addTag('u1', 'friend')).toEqual({ error: 'notContact' })
    expect(store.tagsFor('u1')).toEqual([])
  })

  it('refuses a slug the DB constraint would reject, without a round trip', async () => {
    const store = await tagStore()

    expect(await store.addTag('u1', 'Best Friend')).toEqual({ error: 'invalidTag' })
    expect(await store.addTag('u1', '1st')).toEqual({ error: 'invalidTag' })
    expect(state.writes).toEqual([])
    expect(store.tagsFor('u1')).toEqual([])
  })

  it('removeTag deletes exactly the one row and drops the contact key when empty', async () => {
    const store = await tagStore()
    await store.addTag('u1', 'friend')
    await store.addTag('u1', 'work')
    state.writes = []

    expect(await store.removeTag('u1', 'work')).toEqual({})
    expect(state.writes).toEqual([{
      table: 'profile_contact_tags',
      op: 'delete',
      payload: { owner_id: 'viewer-1', contact_id: 'u1', tag: 'work' }
    }])
    expect(store.tagsFor('u1')).toEqual(['friend'])

    await store.removeTag('u1', 'friend')
    // Not an empty array left behind: the contact leaves the map entirely.
    expect(store.tagsByContact.value).toEqual({})
  })

  it('re-adding or re-removing the same tag is a no-op, not a duplicate write', async () => {
    const store = await tagStore()
    await store.addTag('u1', 'friend')
    state.writes = []

    expect(await store.addTag('u1', 'friend')).toEqual({})
    expect(await store.removeTag('u1', 'work')).toEqual({})
    expect(state.writes).toEqual([])
    expect(store.tagsFor('u1')).toEqual(['friend'])
  })

  it('toggleTag adds what is missing and removes what is there', async () => {
    const store = await tagStore()

    await store.toggleTag('u1', 'family')
    expect(store.hasTag('u1', 'family')).toBe(true)

    await store.toggleTag('u1', 'family')
    expect(store.hasTag('u1', 'family')).toBe(false)
    expect(state.writes.map((w) => w.op)).toEqual(['insert', 'delete'])
  })

  it('forget drops every label on one person locally', async () => {
    const store = await tagStore()
    await store.addTag('u1', 'friend')
    await store.addTag('u2', 'work')
    state.writes = []

    store.forget('u1')

    expect(store.tagsByContact.value).toEqual({ u2: ['work'] })
    // Local only — the DB trigger is what actually purges on a broken contact.
    expect(state.writes).toEqual([])
  })

  it('signed out, load empties the map and every mutation refuses without querying', async () => {
    const store = await tagStore()
    await store.addTag('u1', 'friend')
    state.selects = {}
    state.writes = []
    userId.value = null

    await store.load()

    expect(store.tagsByContact.value).toEqual({})
    expect(store.loaded.value).toBe(false)
    expect(await store.addTag('u1', 'friend')).toEqual({ error: 'notSignedIn' })
    expect(await store.removeTag('u1', 'friend')).toEqual({ error: 'notSignedIn' })
    expect(state.selects).toEqual({})
    expect(state.writes).toEqual([])
  })

  it('startRealtime binds one owner-scoped subscription and reloads on any change', async () => {
    tables.profile_contact_tags = [tag('u1', 'friend')]
    const store = await tagStore()

    store.startRealtime()

    expect(state.bindings).toHaveLength(1)
    expect(state.bindings[0]!.config).toMatchObject({
      event: '*',
      table: 'profile_contact_tags',
      filter: 'owner_id=eq.viewer-1'
    })

    // The purge trigger's deletes arrive here too — that is how a removed
    // contact's chips disappear without a reload.
    state.bindings[0]!.handler()
    await vi.waitFor(() => expect(store.tagsFor('u1')).toEqual(['friend']))

    store.stopRealtime()
  })

  it('refcounts the channel: it survives one subscriber leaving, closes on the last', async () => {
    const store = await tagStore()

    store.startRealtime()
    store.startRealtime()
    // The second subscriber reuses the live channel rather than reopening it.
    expect(state.channels).toHaveLength(1)
    expect(state.removed).toHaveLength(0)

    store.stopRealtime()
    expect(state.removed).toHaveLength(0)

    store.stopRealtime()
    expect(state.removed).toHaveLength(1)
    // Already closed: an extra stop is not a second removal.
    store.stopRealtime()
    expect(state.removed).toHaveLength(1)
  })

  it('startRealtime does nothing while signed out', async () => {
    const store = await tagStore()
    userId.value = null

    store.startRealtime()

    expect(state.channels).toEqual([])
    expect(state.bindings).toEqual([])
  })

  it('rebind moves the map AND the channel to the new account', async () => {
    tables.profile_contact_tags = [tag('u1', 'friend'), tag('u9', 'work', 'viewer-2')]
    const store = await tagStore()
    await store.load()
    store.startRealtime()
    expect(store.tagsFor('u1')).toEqual(['friend'])

    userId.value = 'viewer-2'
    await store.rebind()

    // One person's private notes must never appear on another's contacts.
    expect(store.tagsByContact.value).toEqual({ u9: ['work'] })
    expect(state.removed).toHaveLength(1)
    expect(state.bindings.at(-1)!.config.filter).toBe('owner_id=eq.viewer-2')
    // The components that registered are still mounted, so the refcount holds:
    // one stop still closes the channel.
    store.stopRealtime()
    expect(state.removed).toHaveLength(2)
  })

  it('rebind to signed-out wipes the map and the subscription entirely', async () => {
    const store = await tagStore()
    await store.addTag('u1', 'friend')
    store.startRealtime()

    userId.value = null
    await store.rebind()

    expect(store.tagsByContact.value).toEqual({})
    expect(store.loaded.value).toBe(false)
    expect(state.removed).toHaveLength(1)
  })
})
