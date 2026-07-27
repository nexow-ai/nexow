// @vitest-environment node
//
// The node-reachable halves of the privacy-mode moves:
//
//  * bundle assembly for activation — docsToBundle over a doc snapshot, then
//    mergeVaultSecretsIntoBundle folding the decrypted vault rows into connection
//    credentials + BYOK secrets;
//  * the bots stash round-trip (stash+delete on activation, restore-paused on
//    deactivation) against a stubbed Supabase client and localStorage.
//
// The full flows (importBundle/wipeLocalData, replication teardown/rehydration)
// need a browser and are exercised manually / by the verifier.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DocCollection } from '~/sync/docTypes'
import { docsToBundle, type DocSnapshot } from '~/sync/shred'
import {
  BOTS_STASH_KEY,
  handleRemoteStorageMode,
  mergeVaultSecretsIntoBundle,
  restoreStashedBots,
  stashAndDeleteBots
} from '~/sync/privacyMode'
import { cacheHas, cacheSet, __resetDocCache } from '~/sync/cache'
import { setStorageMode, storageMode } from '~/sync/mode'

// ---------------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------------

function snapshotOf(collections: Partial<Record<DocCollection, Map<string, unknown>>>): DocSnapshot {
  const bucket = (c: DocCollection) => collections[c] ?? new Map<string, unknown>()
  return {
    get: (c, id) => bucket(c).get(id),
    getAll: (c) => [...bucket(c).values()],
    entries: (c) => [...bucket(c).entries()]
  }
}

// node has no localStorage — a Map-backed stand-in is all the stash needs.
const store = new Map<string, string>()

beforeEach(() => {
  store.clear()
  ;(globalThis as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    }
  }
})

afterEach(() => {
  delete (globalThis as Record<string, unknown>).localStorage
})

interface BotsStubState {
  bots: Record<string, unknown>[]
  selectError?: string
  inserted: Record<string, unknown>[]
  deletedFrom: string[]
}

/** Just enough of the supabase-js surface for the two bots helpers. */
function stubClient(state: BotsStubState): SupabaseClient {
  return {
    from(table: string) {
      if (table === 'bots') {
        return {
          select: async () =>
            state.selectError
              ? { data: null, error: { message: state.selectError } }
              : { data: state.bots, error: null },
          delete: () => ({
            eq: async (_col: string, _val: string) => {
              state.deletedFrom.push('bots')
              state.bots = []
              return { error: null }
            }
          }),
          insert: async (rows: Record<string, unknown>[]) => {
            state.inserted.push(...rows)
            return { error: null }
          }
        }
      }
      if (table === 'bot_connections') {
        return {
          delete: () => ({
            eq: async () => {
              state.deletedFrom.push('bot_connections')
              return { error: null }
            }
          })
        }
      }
      throw new Error(`unexpected table ${table}`)
    }
  } as unknown as SupabaseClient
}

// ---------------------------------------------------------------------------------
// docsToBundle + vault merge (activation step 3)
// ---------------------------------------------------------------------------------

describe('mergeVaultSecretsIntoBundle', () => {
  function cloudBundle() {
    return docsToBundle(
      snapshotOf({
        connection: new Map([
          ['c1', { id: 'c1', venueId: 'oanda', label: 'OANDA demo', hasCredentials: true }],
          ['c2', { id: 'c2', venueId: 'binance', label: 'Binance', hasCredentials: false }]
        ]),
        widget: new Map([['w1', { widgetId: 'w1', versions: [], activeVersionId: null }]]),
        settings: new Map([['nexow-locale', { v: 'en' }]])
      }),
      123
    )
  }

  it('folds connection secrets into their connection and BYOK rows into bundle.secrets', () => {
    const bundle = mergeVaultSecretsIntoBundle(cloudBundle(), [
      { name: 'connection:c1', value: JSON.stringify({ apiKey: 'k-live', accountId: 'a-1' }) },
      { name: 'anthropic', value: 'sk-ant-test' }
    ])

    const c1 = bundle.connections.find((c) => c.id === 'c1')!
    expect(c1.credentials).toEqual({ apiKey: 'k-live', accountId: 'a-1' })
    // The doc-side hasCredentials flag never survives into the bundle shape.
    expect('hasCredentials' in c1).toBe(false)
    // The credential-less connection keeps its empty map.
    expect(bundle.connections.find((c) => c.id === 'c2')!.credentials).toEqual({})
    expect(bundle.secrets).toEqual([{ name: 'anthropic', value: 'sk-ant-test' }])
    expect(bundle.includesSecrets).toBe(true)
    // Sanity: the rest of the doc snapshot made it across.
    expect(bundle.widgets.widgets).toHaveLength(1)
    expect(bundle.local['nexow-locale']).toBe('en')
  })

  it('skips orphaned and malformed vault rows without poisoning the move', () => {
    const bundle = mergeVaultSecretsIntoBundle(cloudBundle(), [
      { name: 'connection:ghost', value: JSON.stringify({ apiKey: 'x' }) }, // no such connection
      { name: 'connection:c1', value: 'not json' } // unparseable
    ])
    expect(bundle.connections.find((c) => c.id === 'c1')!.credentials).toEqual({})
    expect(bundle.secrets).toEqual([])
  })
})

// ---------------------------------------------------------------------------------
// Bots stash round-trip (activation step 7 / deactivation step 5)
// ---------------------------------------------------------------------------------

describe('bots stash round-trip', () => {
  const bots = [
    {
      id: 'b1',
      user_id: 'u1',
      title: 'Momentum scout',
      kind: 'processor',
      spec: { steps: [] },
      schedule: '*/5 * * * *',
      delivery: ['inbox', 'db'],
      db_sink: { connectionId: 'c1', table: 'public.sig' },
      enabled: true,
      state: { runs: 42 },
      created_at: '2026-01-01T00:00:00Z'
    },
    {
      id: 'b2',
      user_id: 'u1',
      title: 'FX alert',
      kind: 'processor',
      spec: { steps: [1] },
      schedule: '0 * * * *',
      delivery: [],
      enabled: false
    }
  ]

  it('stashes, deletes, and restores the bots paused with ids preserved', async () => {
    const state: BotsStubState = { bots: [...bots], inserted: [], deletedFrom: [] }
    const client = stubClient(state)

    const stashed = await stashAndDeleteBots(client, 'u1')
    expect(stashed).toBe(2)
    // Rows and broker credentials both left the cloud.
    expect(state.deletedFrom).toEqual(['bots', 'bot_connections'])
    expect(JSON.parse(store.get(BOTS_STASH_KEY)!)).toHaveLength(2)

    const restored = await restoreStashedBots(client, 'u1')
    expect(restored).toBe(2)
    expect(store.has(BOTS_STASH_KEY)).toBe(false) // stash cleared after success
    expect(state.inserted).toHaveLength(2)
    const b1 = state.inserted.find((r) => r.id === 'b1')!
    // Everything the user authored survives; enabled is forced OFF (broker
    // credentials were deleted on activation); executor-owned state is dropped.
    expect(b1).toMatchObject({
      user_id: 'u1',
      title: 'Momentum scout',
      kind: 'processor',
      spec: { steps: [] },
      schedule: '*/5 * * * *',
      delivery: ['inbox', 'db'],
      // The database destination has to come back with it: bots_db_sink_chk rejects
      // 'db' delivery without a sink, which would fail the whole restore insert.
      db_sink: { connectionId: 'c1', table: 'public.sig' },
      enabled: false
    })
    expect('state' in b1).toBe(false)
    expect(state.inserted.find((r) => r.id === 'b2')!.db_sink).toBeNull()
    expect(state.inserted.every((r) => r.enabled === false)).toBe(true)
  })

  it('still deletes broker credentials when there are no bots, without clobbering an older stash', async () => {
    store.set(BOTS_STASH_KEY, JSON.stringify([bots[0]]))
    const state: BotsStubState = { bots: [], inserted: [], deletedFrom: [] }

    const stashed = await stashAndDeleteBots(stubClient(state), 'u1')
    expect(stashed).toBe(0)
    expect(state.deletedFrom).toEqual(['bots', 'bot_connections'])
    // A zero-row run must not overwrite a stash from an earlier partial attempt.
    expect(JSON.parse(store.get(BOTS_STASH_KEY)!)).toHaveLength(1)
  })

  it('throws before touching anything when the bots cannot be read', async () => {
    const state: BotsStubState = { bots: [...bots], selectError: 'network down', inserted: [], deletedFrom: [] }
    await expect(stashAndDeleteBots(stubClient(state), 'u1')).rejects.toThrow(/network down/)
    expect(state.deletedFrom).toEqual([])
    expect(store.has(BOTS_STASH_KEY)).toBe(false)
  })

  it('restore is a no-op without a stash and tolerates a corrupt one', async () => {
    const state: BotsStubState = { bots: [], inserted: [], deletedFrom: [] }
    expect(await restoreStashedBots(stubClient(state), 'u1')).toBe(0)

    store.set(BOTS_STASH_KEY, '{not json')
    expect(await restoreStashedBots(stubClient(state), 'u1')).toBe(0)
    expect(state.inserted).toEqual([])
    // A corrupt stash is consumed rather than wedging every future deactivation.
    expect(store.has(BOTS_STASH_KEY)).toBe(false)
  })
})

// ---------------------------------------------------------------------------------
// Remote storage-mode sentinel (privacy activation propagating to live devices)
// ---------------------------------------------------------------------------------

describe('handleRemoteStorageMode', () => {
  afterEach(() => {
    setStorageMode('local')
    __resetDocCache()
  })

  // Regression: privacy activation wiped user_docs but told nobody — a second
  // device still in cloud mode kept flushing its outbox, silently re-CREATING rows
  // in the cloud the user had just emptied behind a typed confirmation. The wipe
  // now leaves a {mode:'local'} meta sentinel; devices applying it must stop
  // replicating immediately and reboot through the profile-driven local path.
  it('tears down replication and reboots when the account went local elsewhere', () => {
    setStorageMode('cloud')
    cacheSet('meta', 'storage-mode', { mode: 'local' })
    cacheSet('widget', 'w1', { widgetId: 'w1' }) // stale replication state

    const reload = vi.fn()
    expect(handleRemoteStorageMode(['storage-mode'], reload)).toBe(true)

    expect(reload).toHaveBeenCalledTimes(1)
    expect(storageMode()).toBe('local')
    expect(cacheHas('widget', 'w1')).toBe(false) // teardown dropped the cache
  })

  it('ignores unrelated meta ids, cloud sentinels, and devices already local', () => {
    const reload = vi.fn()

    setStorageMode('cloud')
    expect(handleRemoteStorageMode(['migrated'], reload)).toBe(false)

    cacheSet('meta', 'storage-mode', { mode: 'cloud' })
    expect(handleRemoteStorageMode(['storage-mode'], reload)).toBe(false)

    setStorageMode('local')
    cacheSet('meta', 'storage-mode', { mode: 'local' })
    expect(handleRemoteStorageMode(['storage-mode'], reload)).toBe(false)

    expect(reload).not.toHaveBeenCalled()
  })
})
