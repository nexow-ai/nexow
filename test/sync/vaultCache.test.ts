// @vitest-environment node
//
// The tab's plaintext view of the cloud vault, and — the point of this file — how a
// secret saved on ANOTHER device reaches this one.
//
// `user_secrets` carries no realtime feed (ciphertext rows, service-role writes), so
// the propagation path is: mutate → announce a marker doc on user_docs (the feed that
// IS live) → the receiving tab calls refreshVaultCache(). Pinned here:
//
//  * every confirmed mutation announces, with a payload that CHANGES each time (a
//    byte-identical marker would be dropped by the replicator's no-op guard and
//    announce nothing);
//  * a FAILED mutation announces nothing — no chasing a change that never landed;
//  * refresh swaps server truth without a blind window: reads keep resolving to the
//    old value for the whole round trip, never to "absent";
//  * a write confirmed DURING a refresh survives it (the overlay isn't blanket-cleared);
//  * refresh is single-flight, so a burst of markers costs one request;
//  * a reset mid-refresh discards the stale result (account switch).

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setStorageMode } from '~/sync/mode'
import { setSyncSession } from '~/sync/session'
import { META_VAULT_REV_DOC_ID } from '~/sync/docTypes'
import { cacheGet, __resetDocCache } from '~/sync/cache'
import { __resetOutbox } from '~/sync/outbox'
import {
  hydrateVaultCache,
  refreshVaultCache,
  vaultCachePeek,
  vaultCacheSet,
  vaultCacheDelete,
  vaultCacheHydrated,
  resetVaultSecretsCache,
  __resetVaultCache
} from '~/sync/vaultCache'

const UID = 'user-1'

// The vault client is a thin $fetch wrapper; stub the endpoints, not the module.
let serverSecrets: Record<string, string> = {}
let listCalls = 0
let deferList: (() => void) | null = null
let failNextMutation = false

const fetchMock = vi.fn(async (url: string, opts?: { body?: Record<string, unknown> }) => {
  if (url === '/api/vault/list') {
    listCalls++
    if (deferList) await new Promise<void>((resolve) => { deferList = resolve })
    return {
      secrets: Object.entries(serverSecrets).map(([name, value]) => ({ name, value })),
      undecryptable: []
    }
  }
  if (failNextMutation) {
    failNextMutation = false
    throw new Error('vault unreachable')
  }
  if (url === '/api/vault/set') {
    serverSecrets[opts!.body!.name as string] = opts!.body!.value as string
    return { ok: true }
  }
  if (url === '/api/vault/delete') {
    for (const n of opts!.body!.names as string[]) delete serverSecrets[n]
    return { ok: true }
  }
  throw new Error(`unexpected fetch ${url}`)
})

function markerDoc() {
  return cacheGet<{ rev?: number; by?: string }>('meta', META_VAULT_REV_DOC_ID)
}

beforeEach(() => {
  vi.stubGlobal('$fetch', fetchMock)
  fetchMock.mockClear()
  serverSecrets = {}
  listCalls = 0
  deferList = null
  failNextMutation = false
  __resetVaultCache()
  __resetDocCache()
  __resetOutbox()
  setStorageMode('cloud')
  // enqueueDoc needs a uid; syncClient stays inert so nothing ever flushes.
  setSyncSession(null as unknown as SupabaseClient, ref({ id: UID }) as never)
})

describe('announcing vault changes', () => {
  it('bumps the marker doc on every confirmed save, with a payload that changes', async () => {
    await hydrateVaultCache()
    expect(markerDoc()).toBeUndefined()

    await vaultCacheSet('connection:oanda-1', JSON.stringify({ apiKey: 'k1' }))
    const first = markerDoc()
    expect(first?.rev).toBe(1)
    expect(first?.by).toBeTruthy()

    await vaultCacheSet('anthropic', 'sk-ant-x')
    expect(markerDoc()?.rev).toBe(2)
    // The replicator drops rows whose data is byte-identical to what a receiver
    // already holds — a marker that repeated itself would announce nothing.
    expect(JSON.stringify(markerDoc())).not.toBe(JSON.stringify(first))
  })

  it('bumps the marker on delete too', async () => {
    await hydrateVaultCache()
    await vaultCacheSet('anthropic', 'sk-ant-x')
    await vaultCacheDelete(['anthropic'])
    expect(markerDoc()?.rev).toBe(2)
    expect(vaultCachePeek('anthropic')).toBeUndefined()
  })

  it('announces nothing when the vault write failed', async () => {
    await hydrateVaultCache()
    failNextMutation = true
    await expect(vaultCacheSet('anthropic', 'sk-ant-x')).rejects.toThrow('vault unreachable')
    expect(markerDoc()).toBeUndefined()
    expect(vaultCachePeek('anthropic')).toBeUndefined()
  })

  it('does not announce a write that a mid-flight account switch retired', async () => {
    await hydrateVaultCache()
    const save = vaultCacheSet('anthropic', 'sk-ant-x')
    resetVaultSecretsCache()
    await save
    expect(markerDoc()).toBeUndefined()
  })
})

describe('refreshVaultCache', () => {
  it('picks up a secret another device saved', async () => {
    await hydrateVaultCache()
    expect(vaultCachePeek('connection:oanda-1')).toBeUndefined()

    // The other device's write lands straight in the server-side vault.
    serverSecrets['connection:oanda-1'] = JSON.stringify({ apiKey: 'from-desktop' })
    await refreshVaultCache()

    expect(vaultCachePeek('connection:oanda-1')).toBe(JSON.stringify({ apiKey: 'from-desktop' }))
  })

  it('picks up a secret another device REMOVED', async () => {
    serverSecrets['anthropic'] = 'sk-ant-old'
    await hydrateVaultCache()
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-old')

    delete serverSecrets['anthropic']
    await refreshVaultCache()

    expect(vaultCachePeek('anthropic')).toBeUndefined()
  })

  it('never blanks a reader mid-flight (the reason it is not a reset)', async () => {
    serverSecrets['anthropic'] = 'sk-ant-old'
    await hydrateVaultCache()

    deferList = () => {}
    const refresh = refreshVaultCache()
    await Promise.resolve()
    // The request is on the wire; a widget poll landing here must still see a key.
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-old')
    expect(vaultCacheHydrated()).toBe(true)

    serverSecrets['anthropic'] = 'sk-ant-new'
    deferList!()
    await refresh
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-new')
  })

  it('keeps a local save that was confirmed DURING the refresh', async () => {
    await hydrateVaultCache()

    deferList = () => {}
    const refresh = refreshVaultCache()
    await Promise.resolve()

    // This tab saves while the list request is still out; the response cannot
    // contain it, so blanket-clearing the overlay would lose the save.
    const release = deferList!
    deferList = null
    await vaultCacheSet('anthropic', 'sk-ant-mine')
    release()
    await refresh

    expect(vaultCachePeek('anthropic')).toBe('sk-ant-mine')
  })

  it('is single-flight — a burst of markers costs one request', async () => {
    await hydrateVaultCache()
    expect(listCalls).toBe(1)

    deferList = () => {}
    const a = refreshVaultCache()
    await Promise.resolve()
    const b = refreshVaultCache()
    const c = refreshVaultCache()
    deferList!()
    await Promise.all([a, b, c])

    expect(listCalls).toBe(2)
  })

  it('hydrates instead when nothing is cached yet', async () => {
    serverSecrets['anthropic'] = 'sk-ant-x'
    expect(vaultCacheHydrated()).toBe(false)
    await refreshVaultCache()
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-x')
  })

  it('discards its result when an account switch lands mid-flight', async () => {
    serverSecrets['anthropic'] = 'sk-ant-a'
    await hydrateVaultCache()

    deferList = () => {}
    const refresh = refreshVaultCache()
    await Promise.resolve()
    // Account B signs in while A's refresh is on the wire.
    resetVaultSecretsCache()
    deferList!()
    await refresh

    // A's secrets must NOT repopulate B's cache.
    expect(vaultCacheHydrated()).toBe(false)
    expect(vaultCachePeek('anthropic')).toBeUndefined()
  })

  it('surfaces a failed refresh and leaves the working cache alone', async () => {
    serverSecrets['anthropic'] = 'sk-ant-old'
    await hydrateVaultCache()

    fetchMock.mockImplementationOnce(async () => { throw new Error('offline') })
    await expect(refreshVaultCache()).rejects.toThrow('offline')

    expect(vaultCachePeek('anthropic')).toBe('sk-ant-old')
  })
})
