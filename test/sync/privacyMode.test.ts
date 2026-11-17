// @vitest-environment node
//
// The node-reachable halves of the privacy-mode moves:
//
//  * bundle assembly for activation — docsToBundle over a doc snapshot, then
//    mergeVaultSecretsIntoBundle folding the decrypted vault rows into connection
//    credentials + BYOK secrets;
//  * the bots stash (stash+delete on activation — the migration runner converts the
//    stash into widgets; deactivation re-creates nothing) against a stubbed Supabase
//    client and localStorage.
//
// The full flows (importBundle/wipeLocalData, replication teardown/rehydration)
// need a browser and are exercised manually / by the verifier.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DocCollection } from '~/sync/docTypes'
import { docsToBundle, type DocSnapshot } from '~/sync/shred'
import {
  BOTS_STASH_KEY,
  assertWidgetRuntimeCopy,
  handleRemoteStorageMode,
  mergeVaultSecretsIntoBundle,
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

describe('private widget data verification before source deletion', () => {
  const original = () => ({ state: [{ widgetId: 'widget', state: { input: '', enabled: false, progress: 0, timer: { endAt: 1_900_000_000_000 } } }],
    data: [{ widgetId: 'widget', key: 'task', value: { text: 'Keep', done: true }, updatedAt: 123 }] })
  it('verifies actual values rather than equal collection counts', () => {
    expect(() => assertWidgetRuntimeCopy(original(), original())).not.toThrow()
    expect(() => assertWidgetRuntimeCopy({ ...original(), state: [{ widgetId: 'widget', state: { input: 'stale' } }] }, original())).toThrow('source has been kept')
    expect(() => assertWidgetRuntimeCopy({ ...original(), data: [{ widgetId: 'widget', key: 'task', value: { text: 'stale', done: false }, updatedAt: 123 }] }, original())).toThrow('source has been kept')
    expect(() => assertWidgetRuntimeCopy({ ...original(), data: [] }, original())).toThrow('source has been kept')
  })
  it('ignores object property order without treating deleted tasks as present', () => {
    const actual = original()
    actual.data[0]!.value = { done: true, text: 'Keep' }
    expect(() => assertWidgetRuntimeCopy(actual, original())).not.toThrow()
    expect(() => assertWidgetRuntimeCopy(original(), { ...original(), data: [] })).toThrow()
  })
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

  it('stashes the bots on the device with their ids and deletes the cloud rows', async () => {
    const state: BotsStubState = { bots: [...bots], inserted: [], deletedFrom: [] }
    const client = stubClient(state)

    const stashed = await stashAndDeleteBots(client, 'u1')
    expect(stashed).toBe(2)
    // Rows and broker credentials both left the cloud.
    expect(state.deletedFrom).toEqual(['bots', 'bot_connections'])
    // The stash is the ROW, untouched: it is what the migration runner converts into
    // widgets while the account is in privacy mode.
    const stash = JSON.parse(store.get(BOTS_STASH_KEY)!) as Array<Record<string, unknown>>
    expect(stash.map((r) => r.id)).toEqual(['b1', 'b2'])
    expect(stash[0]).toMatchObject({ title: 'Momentum scout', db_sink: { connectionId: 'c1', table: 'public.sig' } })
    expect(state.inserted).toEqual([])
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
