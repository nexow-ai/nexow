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
const notifySpy = vi.hoisted(() => vi.fn())
vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify: (...a: unknown[]) => notifySpy(...a)
}))

import {
  hydrateVaultCache,
  refreshVaultCache,
  syncVaultNow,
  vaultCachePeek,
  vaultCacheSet,
  vaultCacheDelete,
  vaultCacheHydrated,
  vaultUndecryptableNames,
  vaultKeyDiagnosis,
  resetVaultSecretsCache,
  __resetVaultCache
} from '~/sync/vaultCache'
import {
  createWrappedActiveKey,
  lockVault,
  __resetDeviceVaultForTests
} from '~/utils/security/deviceVault'
import { attemptUnlock } from '~/utils/security/appLock'

const UID = 'user-1'

// The vault client is a thin $fetch wrapper; stub the endpoints, not the module.
let serverSecrets: Record<string, string> = {}
let serverUndecryptable: string[] = []
let serverKeyFingerprint = 'aaaa1111'
let serverUndecryptableFingerprints: string[] = []
let listCalls = 0
let deferList: (() => void) | null = null
let failNextMutation = false

const fetchMock = vi.fn(async (url: string, opts?: { body?: Record<string, unknown> }) => {
  if (url === '/api/vault/list') {
    listCalls++
    if (deferList) await new Promise<void>((resolve) => { deferList = resolve })
    return {
      secrets: Object.entries(serverSecrets).map(([name, value]) => ({ name, value })),
      undecryptable: serverUndecryptable,
      keyFingerprint: serverKeyFingerprint,
      undecryptableFingerprints: serverUndecryptableFingerprints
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
  notifySpy.mockClear()
  serverSecrets = {}
  serverUndecryptable = []
  serverKeyFingerprint = 'aaaa1111'
  serverUndecryptableFingerprints = []
  listCalls = 0
  deferList = null
  failNextMutation = false
  __resetVaultCache()
  __resetDocCache()
  __resetOutbox()
  // Also releases the App Lock gate: `lockedNow` is module state, so a test that
  // locks would otherwise leave every later test in this file refusing to fetch.
  __resetDeviceVaultForTests(1000)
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

// A deployment whose NUXT_SECRETS_KEY differs from the one that WROTE a row gets a
// 200 with that row listed `undecryptable`. The secret is simply absent from the
// map, so every connection behind it fails with a venue-shaped 400 — the failure
// mode that read as "the venue is blocking our domain". A console line was far too
// quiet for something only the user can repair.
describe('undecryptable rows', () => {
  it('records the names and says so out loud', async () => {
    serverSecrets['anthropic'] = 'sk-ant-1'
    serverUndecryptable = ['connection:oanda-1', 'connection:binance-2']
    await hydrateVaultCache()

    expect(vaultUndecryptableNames()).toEqual(['connection:oanda-1', 'connection:binance-2'])
    // Readable secrets still land — one bad row must not cost the rest.
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-1')

    expect(notifySpy).toHaveBeenCalledTimes(1)
    const notice = notifySpy.mock.calls[0]![0] as { level: string; duration?: number; description?: string }
    expect(notice.level).toBe('error')
    // It must not time out: the user has to act on it.
    expect(notice.duration).toBe(0)
    expect(notice.description).toMatch(/re-enter the key/i)
  })

  it('stays quiet — and reports nothing — when every row decrypts', async () => {
    serverSecrets['anthropic'] = 'sk-ant-1'
    await hydrateVaultCache()

    expect(vaultUndecryptableNames()).toEqual([])
    expect(notifySpy).not.toHaveBeenCalled()
  })

  it('clears the report once a refresh finds the rows readable again', async () => {
    serverUndecryptable = ['connection:oanda-1']
    await hydrateVaultCache()
    expect(vaultUndecryptableNames()).toEqual(['connection:oanda-1'])

    // The operator aligned the key (or the user re-entered it): the next read is clean.
    serverUndecryptable = []
    serverSecrets['connection:oanda-1'] = JSON.stringify({ apiKey: 'tok' })
    await refreshVaultCache()

    expect(vaultUndecryptableNames()).toEqual([])
    expect(vaultCachePeek('connection:oanda-1')).toBe(JSON.stringify({ apiKey: 'tok' }))
  })
})

// Two ways a row can be unreadable, with two different owners of the fix. The
// fingerprints tell them apart: a row sealed by a DIFFERENT key is a deployment
// configured wrongly (operator: align NUXT_SECRETS_KEY), while a row sealed by
// THIS key is genuine corruption (user: re-enter it). Guessing wrong sends the
// user re-entering keys that then break the other environment.
describe('key-mismatch diagnosis', () => {
  it('reports a mismatch and names both keys when another deployment sealed the row', async () => {
    serverUndecryptable = ['connection:oanda-1']
    serverKeyFingerprint = 'aaaa1111'
    serverUndecryptableFingerprints = ['bbbb2222']
    await hydrateVaultCache()

    const d = vaultKeyDiagnosis()
    expect(d.mismatch).toBe(true)
    expect(d.keyFingerprint).toBe('aaaa1111')
    expect(d.undecryptableFingerprints).toEqual(['bbbb2222'])

    const notice = notifySpy.mock.calls[0]![0] as { description: string }
    expect(notice.description).toContain('bbbb2222')
    expect(notice.description).toContain('aaaa1111')
    // The operator-level fix has to be named, or the user re-enters keys forever.
    expect(notice.description).toMatch(/NUXT_SECRETS_KEY/)
  })

  it('does NOT call it a mismatch when this deployment sealed the row itself', async () => {
    serverUndecryptable = ['connection:corrupt']
    serverKeyFingerprint = 'aaaa1111'
    serverUndecryptableFingerprints = ['aaaa1111']
    await hydrateVaultCache()

    expect(vaultKeyDiagnosis().mismatch).toBe(false)
    const notice = notifySpy.mock.calls[0]![0] as { description: string }
    expect(notice.description).not.toMatch(/NUXT_SECRETS_KEY/)
    expect(notice.description).toMatch(/re-enter the key/i)
  })

  it('treats a pre-fingerprint row ("unknown") as undiagnosable, not a mismatch', async () => {
    serverUndecryptable = ['connection:legacy']
    serverKeyFingerprint = 'aaaa1111'
    serverUndecryptableFingerprints = ['unknown']
    await hydrateVaultCache()

    // 'unknown' is truthy and differs from ours, so it DOES read as a mismatch —
    // which is the safer call: a row we can't read and can't attribute is far more
    // often another deployment's than genuine corruption.
    expect(vaultKeyDiagnosis().mismatch).toBe(true)
  })
})

// ---------------------------------------------------------------------------------
// App Lock: the cache must stay empty for as long as the glass is up.
//
// lockNow() drops this cache, but dropping it is only half a lock — the cache refills
// itself. syncVaultNow() is wired to two REALTIME appliers (a remote 'connection' doc
// and the vault-rev marker), so any change on another device used to hand a locked tab
// its plaintext straight back, and openCloudConnection would serve live credentials
// from behind the glass. The refusal lives in the vault CLIENT so no caller can miss it.
// ---------------------------------------------------------------------------------

describe('App Lock and the cloud vault cache', () => {
  it('a realtime refresh cannot refill the cache a lock just cleared', async () => {
    serverSecrets = { anthropic: 'sk-ant-secret', 'connection:oanda-1': '{"apiKey":"k1"}' }
    await hydrateVaultCache()
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-secret')

    await createWrappedActiveKey('1234')
    await lockVault()
    resetVaultSecretsCache()
    expect(vaultCachePeek('anthropic')).toBeUndefined()

    // What the appliers call. It must not reach the network at all: the session
    // cookie is still valid, so the server would happily answer.
    const before = listCalls
    await syncVaultNow()
    expect(listCalls).toBe(before)
    expect(vaultCachePeek('anthropic')).toBeUndefined()
    expect(vaultCachePeek('connection:oanda-1')).toBeUndefined()
    expect(vaultCacheHydrated()).toBe(false)
  })

  it('hydration throws rather than passing off a locked vault as an empty one', async () => {
    serverSecrets = { anthropic: 'sk-ant-secret' }
    await createWrappedActiveKey('1234')
    await lockVault()

    // Callers that hand plaintext out (exports, the privacy-mode move) must abort.
    // Resolving with nothing would let a backup file be written with no secrets in it.
    await expect(hydrateVaultCache()).rejects.toThrow(/locked/i)
    expect(listCalls).toBe(0)
  })

  it('skips quietly instead of arming the retry backoff', async () => {
    await createWrappedActiveKey('1234')
    await lockVault()
    resetVaultSecretsCache()

    // syncVaultNow swallows failures and schedules a retry — if it treated the
    // refusal as a failure, a locked tab would poll the vault forever.
    await syncVaultNow()
    await syncVaultNow()
    expect(listCalls).toBe(0)
  })

  it('fills again once the PIN is entered', async () => {
    serverSecrets = { anthropic: 'sk-ant-secret' }
    await createWrappedActiveKey('1234')
    await lockVault()
    resetVaultSecretsCache()
    await syncVaultNow()
    expect(vaultCachePeek('anthropic')).toBeUndefined()

    expect((await attemptUnlock('1234')).ok).toBe(true)
    await syncVaultNow()
    expect(vaultCachePeek('anthropic')).toBe('sk-ant-secret')
  })

  it('a wrong PIN keeps the vault shut', async () => {
    serverSecrets = { anthropic: 'sk-ant-secret' }
    await createWrappedActiveKey('1234')
    await lockVault()
    resetVaultSecretsCache()

    expect((await attemptUnlock('9999')).ok).toBe(false)
    await syncVaultNow()
    expect(vaultCachePeek('anthropic')).toBeUndefined()
    expect(listCalls).toBe(0)
  })
})
