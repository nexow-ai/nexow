// @vitest-environment happy-dom
//
// The workspace layout's dedicated write path, against a scriptable Supabase stub.
//
// The layout is a single whole-blob row per user, so its concurrency rules are the only
// thing standing between two devices and permanent divergence. Three failures used to be
// possible, all of which destroyed a user's canvas silently:
//
//   * A device that never READ the row was still allowed to write it, so one failed fetch
//     at boot let the empty default canvas overwrite the real cloud layout at rev 1.
//   * The push had no precondition, so two devices that both adopted rev N both wrote
//     rev N+1 and whoever landed second erased the other's widgets.
//   * `rev` was ALSO the echo filter, so the losing device dropped the winning row as
//     "its own echo" and kept its stale tree forever — the divergence never healed.
//
// What is pinned here is the repaired contract: read-before-write, compare-and-set on
// rev, and echo suppression by writer IDENTITY.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { ref } from 'vue'
import type { SupabaseClient } from '@supabase/supabase-js'
import { setSyncSession } from '~/sync/session'
import { __resetLocalMirror, WORKSPACES_KEY } from '~/sync/localMirror'
import { flushLayoutPush, queueLayoutPush, startLayoutSync, stopLayoutSync, WORKSPACES_OWNER_KEY } from '~/sync/layoutSync'
import { triggerWake, __resetWake } from '~/sync/wake'
import type { WorkspacesBlob } from '~/sync/shred'

const USER = 'layout-user'

function blob(...names: string[]): WorkspacesBlob {
  return {
    workspaces: names.map((n, i) => ({
      id: `ws-${i}`,
      name: n,
      dashboards: [{ id: `d-${i}`, name: n, widgets: [], groups: [] }]
    })),
    activeWorkspaceId: 'ws-0'
  } as unknown as WorkspacesBlob
}

// ---- scriptable Supabase stub -----------------------------------------------------

interface Server {
  row: { layout: unknown, rev: number, origin: string | null } | null
  /** Fail the next N selects (models a transient fetch failure at boot). */
  failSelects: number
  rpcCalls: { layout: unknown, expected: number, origin: string | null }[]
  realtime: ((row: { layout: unknown, rev: number, origin: string | null }) => void) | null
  /** The channel's status callback (captured by subscribe), for driving rejoins. */
  subscribeCb: ((status: string) => void) | null
  /** How many channels have been created — counts (re)subscribes. */
  channels: number
}

const server: Server = { row: null, failSelects: 0, rpcCalls: [], realtime: null, subscribeCb: null, channels: 0 }

function makeClient() {
  return {
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => {
            if (server.failSelects > 0) {
              server.failSelects--
              return { data: null, error: { message: 'network down' } }
            }
            return { data: server.row, error: null }
          }
        })
      })
    }),
    // Mirrors public.push_workspace_layout: conditional on the expected rev.
    rpc: async (_name: string, args: { p_layout: unknown, p_expected_rev: number, p_origin: string | null }) => {
      server.rpcCalls.push({ layout: args.p_layout, expected: args.p_expected_rev, origin: args.p_origin })
      if (args.p_expected_rev <= 0) {
        if (!server.row) {
          server.row = { layout: args.p_layout, rev: 1, origin: args.p_origin }
          return { data: [{ ...server.row, won: true }], error: null }
        }
        return { data: [{ ...server.row, won: false }], error: null }
      }
      if (server.row && server.row.rev === args.p_expected_rev) {
        server.row = { layout: args.p_layout, rev: server.row.rev + 1, origin: args.p_origin }
        return { data: [{ ...server.row, won: true }], error: null }
      }
      return { data: [{ ...(server.row ?? { layout: null, rev: 0, origin: null }), won: false }], error: null }
    },
    channel: () => {
      server.channels++
      const ch = {
        on: (_e: string, _f: unknown, cb: (payload: { new: unknown }) => void) => {
          server.realtime = (row) => cb({ new: row })
          return ch
        },
        subscribe: (statusCb?: (status: string) => void) => {
          server.subscribeCb = statusCb ?? null
          return ch
        }
      }
      return ch
    },
    removeChannel: async () => {}
  } as unknown as SupabaseClient
}

let adopted: WorkspacesBlob[] = []
const adopt = (b: WorkspacesBlob) => { adopted.push(b) }

beforeEach(() => {
  vi.useFakeTimers()
  server.row = null
  server.failSelects = 0
  server.rpcCalls = []
  server.realtime = null
  server.subscribeCb = null
  server.channels = 0
  adopted = []
  __resetLocalMirror()
  __resetWake()
  localStorage.clear()
  setSyncSession(makeClient(), ref({ sub: USER }))
})

afterEach(() => {
  stopLayoutSync()
  vi.useRealTimers()
})

describe('startLayoutSync', () => {
  it('adopts the authoritative row and tracks its rev', async () => {
    server.row = { layout: blob('Cloud'), rev: 7, origin: 'other:1' }
    await startLayoutSync(USER, adopt)

    expect(adopted).toHaveLength(1)
    expect(JSON.stringify(adopted[0])).toBe(JSON.stringify(blob('Cloud')))
    // The next push must build on rev 7.
    queueLayoutPush(blob('Edited'))
    await flushLayoutPush()
    expect(server.rpcCalls.at(-1)?.expected).toBe(7)
  })

  it('seeds a missing row from the device cache', async () => {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(blob('Local')))
    await startLayoutSync(USER, adopt)
    await flushLayoutPush()

    expect(server.row?.rev).toBe(1)
    expect(JSON.stringify(server.row?.layout)).toBe(JSON.stringify(blob('Local')))
    // The cache is now stamped as this account's.
    expect(localStorage.getItem(WORKSPACES_OWNER_KEY)).toBe(USER)
  })

  it('seeds when the cache is stamped as belonging to THIS account', async () => {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(blob('Local')))
    localStorage.setItem(WORKSPACES_OWNER_KEY, USER)
    await startLayoutSync(USER, adopt)
    await flushLayoutPush()

    expect(JSON.stringify(server.row?.layout)).toBe(JSON.stringify(blob('Local')))
  })

  // The cross-account leak: a brand-new account booting on a device that hosted
  // someone else must NOT adopt (and cloud-seed) the previous account's layout.
  it("refuses ANOTHER account's cache — resets to a fresh default in place", async () => {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(blob('Previous account')))
    localStorage.setItem(WORKSPACES_OWNER_KEY, 'someone-else')
    await startLayoutSync(USER, adopt, () => blob('Fresh'))
    await flushLayoutPush()

    // The canvas painted the stale cache synchronously — the default is adopted in place…
    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('Fresh')))
    // …the cloud row is seeded from the default, never the other account's layout…
    expect(JSON.stringify(server.row?.layout)).toBe(JSON.stringify(blob('Fresh')))
    // …and the cache + stamp now belong to this account.
    expect(JSON.parse(localStorage.getItem(WORKSPACES_KEY)!)).toEqual(blob('Fresh'))
    expect(localStorage.getItem(WORKSPACES_OWNER_KEY)).toBe(USER)
  })

  it("without a default factory, ANOTHER account's cache is dropped, not seeded", async () => {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(blob('Previous account')))
    localStorage.setItem(WORKSPACES_OWNER_KEY, 'someone-else')
    await startLayoutSync(USER, adopt)
    await flushLayoutPush()

    expect(server.row).toBeNull()
    expect(localStorage.getItem(WORKSPACES_KEY)).toBeNull()
    expect(localStorage.getItem(WORKSPACES_OWNER_KEY)).toBe(USER)
  })

  // The whole-workspace loss path: a transient fetch failure must not license a write.
  it('refuses to push when the initial fetch failed — the cloud layout survives', async () => {
    server.row = { layout: blob('Real cloud layout'), rev: 4, origin: 'other:1' }
    server.failSelects = 1
    await startLayoutSync(USER, adopt)

    // The canvas ran and the user changed something (or booted an empty default).
    queueLayoutPush(blob('Empty default'))
    await vi.advanceTimersByTimeAsync(600)
    await flushLayoutPush()

    expect(server.rpcCalls).toEqual([])
    expect(JSON.stringify(server.row?.layout)).toBe(JSON.stringify(blob('Real cloud layout')))
    expect(server.row?.rev).toBe(4)
  })

  it('recovers once a retried read succeeds, then flushes what the user changed', async () => {
    server.row = { layout: blob('Cloud'), rev: 2, origin: 'other:1' }
    server.failSelects = 1
    await startLayoutSync(USER, adopt)

    queueLayoutPush(blob('Mine'))
    expect(server.rpcCalls).toEqual([])

    // The reconcile retry fires and succeeds.
    await vi.advanceTimersByTimeAsync(5100)
    await vi.advanceTimersByTimeAsync(0)

    expect(adopted.length).toBeGreaterThan(0)
    // Writes are enabled again.
    queueLayoutPush(blob('Mine again'))
    await flushLayoutPush()
    expect(server.rpcCalls.length).toBeGreaterThan(0)
  })
})

describe('compare-and-set', () => {
  it('a push that loses a concurrent write adopts the winner instead of clobbering it', async () => {
    server.row = { layout: blob('Base'), rev: 3, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    adopted = []

    // Another device writes while we are still holding rev 3.
    server.row = { layout: blob('Peer wrote this'), rev: 4, origin: 'peer:9' }

    queueLayoutPush(blob('Mine'))
    await flushLayoutPush()

    // Our CAS was rejected, so the peer's layout is still authoritative...
    expect(JSON.stringify(server.row.layout)).toBe(JSON.stringify(blob('Peer wrote this')))
    expect(server.row.rev).toBe(4)
    // ...and we adopted it rather than diverging.
    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('Peer wrote this')))
  })

  it('a push that wins advances the rev it will use next time', async () => {
    server.row = { layout: blob('Base'), rev: 1, origin: null }
    await startLayoutSync(USER, adopt)

    queueLayoutPush(blob('One'))
    await flushLayoutPush()
    expect(server.row?.rev).toBe(2)

    queueLayoutPush(blob('Two'))
    await flushLayoutPush()
    expect(server.row?.rev).toBe(3)
    expect(server.rpcCalls.at(-1)?.expected).toBe(2)
  })
})

describe('echo suppression', () => {
  it('ignores our OWN realtime row by writer identity', async () => {
    server.row = { layout: blob('Base'), rev: 1, origin: null }
    await startLayoutSync(USER, adopt)
    queueLayoutPush(blob('Mine'))
    await flushLayoutPush()
    const ourOrigin = server.rpcCalls.at(-1)!.origin
    adopted = []

    server.realtime?.({ layout: blob('Mine'), rev: 2, origin: ourOrigin })
    expect(adopted).toEqual([])
  })

  // The divergence bug: a peer's write carrying a rev this device also reached must be
  // adopted, not discarded as an echo. Identity is what distinguishes them.
  it('adopts a PEER row even when its rev is one this device could have produced', async () => {
    server.row = { layout: blob('Base'), rev: 1, origin: null }
    await startLayoutSync(USER, adopt)
    adopted = []

    server.realtime?.({ layout: blob('Peer'), rev: 2, origin: 'peer:9' })
    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('Peer')))
  })

  it('still drops genuinely stale peer rows (out-of-order delivery)', async () => {
    server.row = { layout: blob('Base'), rev: 5, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    adopted = []

    server.realtime?.({ layout: blob('Old'), rev: 4, origin: 'peer:9' })
    expect(adopted).toEqual([])
  })
})

// The survival kit added for mobile/PWA: a channel that died while the tab was
// backgrounded must rejoin AND re-read what it missed (realtime never replays), and a
// wake signal must recover promptly instead of waiting out heartbeats and backoffs.
describe('channel recovery', () => {
  it('re-reads the authoritative row on (re)SUBSCRIBE — gap recovery', async () => {
    server.row = { layout: blob('Base'), rev: 3, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    expect(adopted).toHaveLength(1)

    // A peer pushed while our socket was dead; the realtime event never arrived.
    server.row = { layout: blob('Newer'), rev: 5, origin: 'peer:9' }
    server.subscribeCb?.('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(1)

    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('Newer')))
    // The next push must build on the recovered rev.
    queueLayoutPush(blob('Edited'))
    await flushLayoutPush()
    expect(server.rpcCalls.at(-1)?.expected).toBe(5)
  })

  it('flushes a PENDING local edit on rejoin instead of adopting over it', async () => {
    server.row = { layout: blob('Base'), rev: 3, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    queueLayoutPush(blob('Mine')) // debounced — still pending

    server.row = { layout: blob('Peer'), rev: 4, origin: 'peer:9' }
    server.subscribeCb?.('SUBSCRIBED')
    await vi.advanceTimersByTimeAsync(1)

    // The pending edit was pushed (CAS at rev 3 → lost) rather than silently dropped;
    // losing adopts the peer's newer row, which is the documented LWW outcome.
    expect(server.rpcCalls.at(-1)?.expected).toBe(3)
    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('Peer')))
  })

  it('resubscribes with backoff after a channel error', async () => {
    server.row = { layout: blob('Base'), rev: 1, origin: null }
    await startLayoutSync(USER, adopt)
    const channelsBefore = server.channels

    server.subscribeCb?.('CHANNEL_ERROR')
    await vi.advanceTimersByTimeAsync(2_000)

    expect(server.channels).toBe(channelsBefore + 1)
  })

  it('recovers on wake: rejoins and adopts what the account wrote while asleep', async () => {
    server.row = { layout: blob('Base'), rev: 2, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    expect(adopted).toHaveLength(1)

    server.row = { layout: blob('FromPhone'), rev: 6, origin: 'peer:9' }
    triggerWake()
    await vi.advanceTimersByTimeAsync(1)

    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('FromPhone')))
  })
})

describe('CAS convergence', () => {
  it('quietly adopts the rev when losing the CAS to an IDENTICAL row (sibling-tab echo)', async () => {
    server.row = { layout: blob('Base'), rev: 2, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    adopted = []

    // A sibling tab already pushed exactly this content as rev 3; we push it under
    // the stale expectation and lose — but nothing diverged.
    server.row = { layout: blob('Same'), rev: 3, origin: 'sibling:2' }
    queueLayoutPush(blob('Same'))
    await flushLayoutPush()

    // No adoption churn, no retry — and the next push builds on the adopted rev.
    expect(adopted).toEqual([])
    queueLayoutPush(blob('Next'))
    await flushLayoutPush()
    expect(server.rpcCalls.at(-1)?.expected).toBe(3)
    expect(server.row?.rev).toBe(4)
  })
})

// The last line of defense for "an empty layout overwrote my dashboards". A
// zero-workspace tree is never something the app legitimately produces, so it can
// only be corruption or a torn read — and publishing it would spread the damage to
// every device. (The RPC enforces the same rule server-side; migration 20260729120000.)
describe('destructive-write guards', () => {
  it('refuses to publish a zero-workspace layout over a populated row', async () => {
    server.row = { layout: blob('Real'), rev: 4, origin: 'other:1' }
    await startLayoutSync(USER, adopt)
    const callsBefore = server.rpcCalls.length

    queueLayoutPush({ workspaces: [], activeWorkspaceId: '' } as unknown as WorkspacesBlob)
    await flushLayoutPush()

    expect(server.rpcCalls).toHaveLength(callsBefore) // never even attempted
    expect(JSON.stringify(server.row.layout)).toBe(JSON.stringify(blob('Real')))
  })

  // A row whose payload we cannot use must not lock this device out of writing: the
  // rev is the CAS identity, and leaving it at 0 sent every push down the "no row
  // exists" insert path, which conflicts, loses, and never lands — the layout then
  // lived in memory only and died on reload.
  it('still tracks the rev of an UNUSABLE row, so the device can heal it', async () => {
    server.row = { layout: { workspaces: [] }, rev: 9, origin: 'other:1' }
    await startLayoutSync(USER, adopt)

    // Nothing adoptable was handed to the canvas…
    expect(adopted).toEqual([])
    // …but a real local layout can now supersede the corrupt row with the right rev.
    queueLayoutPush(blob('Recovered'))
    await flushLayoutPush()
    expect(server.rpcCalls.at(-1)?.expected).toBe(9)
    expect(server.row?.rev).toBe(10)
    expect(JSON.stringify(server.row?.layout)).toBe(JSON.stringify(blob('Recovered')))
  })
})

// A boot whose fetch failed leaves the device read-only: every edit of that session
// exists only in localStorage. When the retry finally succeeds and the account still
// has NO row, that cache is the only copy — it must be seeded, not left to wait for
// the next mutation (a reload in between looked like the work was never saved).
describe('late reconcile', () => {
  it('seeds the cloud row from the device cache once a retried reconcile finds none', async () => {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(blob('Session work')))
    localStorage.setItem(WORKSPACES_OWNER_KEY, USER)
    server.failSelects = 1 // the boot fetch dies → read-only session
    await startLayoutSync(USER, adopt)
    expect(server.row).toBeNull()

    // The 5s reconcile retry succeeds; there is still no authoritative row.
    await vi.advanceTimersByTimeAsync(5_100)
    await flushLayoutPush()

    expect(JSON.stringify(server.row?.layout)).toBe(JSON.stringify(blob('Session work')))
    expect(server.row?.rev).toBe(1)
  })

  it('a late reconcile that FINDS a row adopts it instead of seeding over it', async () => {
    localStorage.setItem(WORKSPACES_KEY, JSON.stringify(blob('Stale local')))
    localStorage.setItem(WORKSPACES_OWNER_KEY, USER)
    server.failSelects = 1
    await startLayoutSync(USER, adopt)

    server.row = { layout: blob('Authoritative'), rev: 3, origin: 'peer:9' }
    await vi.advanceTimersByTimeAsync(5_100)

    expect(JSON.stringify(adopted.at(-1))).toBe(JSON.stringify(blob('Authoritative')))
    expect(server.row.rev).toBe(3) // untouched
  })
})
