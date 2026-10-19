// Publishing is one RPC, and everything interesting is in what the client is
// allowed to send and what it does with the answer.
//
// What this protects:
//
//   * The argument normalisation. `publish_marketplace_asset` is the only writer of
//     the lineage table, so a blank category, a negative price, a whitespace wallet
//     or an absent parent must reach it as the shapes the SQL expects — not as ''
//     /-5/'   '/undefined. `shareToFeed` defaults to TRUE (`!== false`), which is
//     easy to invert by accident.
//   * The parent id is passed through untouched: that is what turns "someone edited
//     my dashboard and shared it" into a chain rather than an unrelated upload.
//   * The two named failures: signed out (no round trip at all) and "a price with
//     nowhere to send the money", which the dialog translates differently from a
//     generic failure.
//   * `publishing` is released on every exit — success, rejection AND throw.
//   * originFromPublish carries the ORIGINAL creator's name down the chain, so a
//     remake of a remake still credits inception.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import {
  useAssetPublish,
  detectWidgetConnectors,
  detectPayloadConnectors
} from '~/composables/marketplace/useAssetPublish'
import type { PublishInput, PublishResult } from '~/composables/marketplace/useAssetPublish'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'

interface RpcRow {
  asset_id: string
  post_id: string | null
  version: number
  root_id: string
  published_at: string
}

const state = {
  data: null as unknown,
  error: null as { message: string } | null,
  throws: false
}

const client = {
  // Parameters declared so `rpc.mock.calls[0][1]` is indexable.
  rpc: vi.fn(async (_fn: string, _args?: Record<string, unknown>) => {
    if (state.throws) throw new Error('offline')
    return { data: state.data, error: state.error }
  }),
  from: vi.fn((_table: string) => {
    const api: Record<string, unknown> = {}
    const self = () => api
    api.select = self
    api.eq = self
    api.in = self
    api.order = self
    api.limit = self
    api.maybeSingle = async () => ({ data: null, error: null })
    api.then = (...args: Parameters<Promise<unknown>['then']>) =>
      Promise.resolve({ data: [], error: null }).then(...args)
    return api
  }),
  channel: vi.fn((name: string) => {
    const ch = { name, on: () => ch, subscribe: () => ch }
    return ch
  }),
  removeChannel: vi.fn(async () => {}),
  // The app's auth plugin reads this on boot; a client without it throws into an
  // unrelated watcher and buries the real output.
  auth: {
    getSession: async () => ({ data: { session: null }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } })
  }
}

const auth = {
  userId: ref<string | null>('author-1'),
  isAuthenticated: ref(true),
  profile: ref<Record<string, unknown> | null>(null)
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => auth)

const row: RpcRow = {
  asset_id: 'asset-9',
  post_id: 'post-9',
  version: 3,
  root_id: 'root-1',
  published_at: '2026-07-30T10:00:00Z'
}

const payload = { kind: 'widget' as const, title: 'Desk', versions: [], activeVersionId: null }

function input(over: Partial<PublishInput> = {}): PublishInput {
  return { kind: 'widget', payload, ...over }
}

/** The arguments of the last publish RPC. */
function lastArgs(): Record<string, unknown> {
  return client.rpc.mock.calls.at(-1)![1] as Record<string, unknown>
}

describe('useAssetPublish', () => {
  beforeEach(() => {
    state.data = [row]
    state.error = null
    state.throws = false
    auth.userId.value = 'author-1'
    client.rpc.mockClear()
  })

  it('refuses without an account, and spends no round trip doing it', async () => {
    auth.userId.value = null
    const api = useAssetPublish()
    expect(await api.publish(input())).toEqual({ error: 'notSignedIn' })
    expect(client.rpc).not.toHaveBeenCalled()
    expect(api.publishing.value).toBe(false)
  })

  it.each(['bot', 'agent'] as const)('refuses to publish a legacy %s, with no round trip — publish the converted widget instead', async (kind) => {
    // Plan Part M5: the panels are gone, so a NEW bot/agent listing would be an
    // artifact nobody can run. The CHECK and sanitizers keep EXISTING rows valid;
    // only the writer refuses, before the RPC.
    const api = useAssetPublish()
    expect(await api.publish(input({ kind, payload: { kind, title: 'Legacy' } as unknown as PublishInput['payload'] }))).toEqual({ error: 'legacyKind' })
    expect(client.rpc).not.toHaveBeenCalled()
    expect(api.publishing.value).toBe(false)
  })

  it('returns the server’s stamps on success', async () => {
    const api = useAssetPublish()
    const { result, error } = await api.publish(input())
    expect(error).toBeUndefined()
    expect(result).toEqual({
      assetId: 'asset-9',
      postId: 'post-9',
      version: 3,
      rootId: 'root-1',
      publishedAt: '2026-07-30T10:00:00Z'
    })
    expect(api.publishing.value).toBe(false)
  })

  it('normalises the optional fields into what the RPC expects', async () => {
    await useAssetPublish().publish(input({
      description: '  a desk  ',
      category: '   ',
      body: '   ',
      priceUsdc: -5,
      sellerWallet: '   ',
      subcategory: '  options flow '
    }))

    const args = lastArgs()
    expect(args.p_description).toBe('a desk')
    expect(args.p_category).toBe('other')
    expect(args.p_tags).toEqual([])
    expect(args.p_connectors).toEqual([])
    expect(args.p_media).toEqual([])
    expect(args.p_parent_id).toBeNull()
    expect(args.p_body).toBeNull()
    // A negative price must never reach the listing.
    expect(args.p_price_usdc).toBe(0)
    expect(args.p_seller_wallet).toBeNull()
    expect(args.p_subcategory).toBe('options flow')
    // Sharing to the feed and listing on the shelf are the defaults — only an
    // explicit false opts out of either.
    expect(args.p_share_to_feed).toBe(true)
    expect(args.p_list_in_marketplace).toBe(true)
    expect(args.p_visibility).toBe('public')
  })

  it('passes the parent version through, which is what makes a lineage a chain', async () => {
    await useAssetPublish().publish(input({
      parentAssetId: 'parent-7',
      shareToFeed: false,
      listInMarketplace: false,
      feedVisibility: 'friends',
      body: '  look at this  ',
      tags: ['btc'],
      connectors: ['binance'],
      priceUsdc: 12.5,
      sellerWallet: '  So1anaAddr  ',
      media: [{ type: 'image', url: 'https://example.com/a.png' }]
    }))

    const args = lastArgs()
    expect(args.p_parent_id).toBe('parent-7')
    expect(args.p_share_to_feed).toBe(false)
    expect(args.p_list_in_marketplace).toBe(false)
    expect(args.p_visibility).toBe('friends')
    expect(args.p_body).toBe('look at this')
    expect(args.p_tags).toEqual(['btc'])
    expect(args.p_connectors).toEqual(['binance'])
    expect(args.p_price_usdc).toBe(12.5)
    expect(args.p_seller_wallet).toBe('So1anaAddr')
    expect(args.p_media).toEqual([{ type: 'image', url: 'https://example.com/a.png' }])
  })

  it('names the one rejection worth naming: a price with nowhere to send the money', async () => {
    state.error = { message: 'a paid listing needs a payout wallet' }
    expect(await useAssetPublish().publish(input({ priceUsdc: 5 }))).toEqual({ error: 'noWallet' })
  })

  it('collapses any other rejection to a generic failure', async () => {
    state.error = { message: 'permission denied for table marketplace_assets' }
    expect(await useAssetPublish().publish(input())).toEqual({ error: 'failed' })
  })

  it('fails rather than inventing stamps when the RPC returns no row', async () => {
    state.data = []
    expect(await useAssetPublish().publish(input())).toEqual({ error: 'failed' })

    state.data = { asset_id: 'not-an-array' }
    expect(await useAssetPublish().publish(input())).toEqual({ error: 'failed' })
  })

  it('releases the busy flag even when the call throws', async () => {
    state.throws = true
    const api = useAssetPublish()
    expect(await api.publish(input())).toEqual({ error: 'failed' })
    expect(api.publishing.value).toBe(false)
  })

  it('holds publishing true for the duration of the call', async () => {
    const api = useAssetPublish()
    const pending = api.publish(input())
    expect(api.publishing.value).toBe(true)
    await pending
    expect(api.publishing.value).toBe(false)
  })
})

describe('originFromPublish', () => {
  beforeEach(() => {
    auth.userId.value = 'author-1'
  })

  const result: PublishResult = {
    assetId: 'asset-9',
    postId: null,
    version: 3,
    rootId: 'root-1',
    publishedAt: '2026-07-30T10:00:00Z'
  }

  it('stamps the version this copy now descends from', () => {
    const origin = useAssetPublish().originFromPublish('widget', result, 'bob')
    expect(origin).toMatchObject({
      kind: 'widget',
      assetId: 'asset-9',
      rootId: 'root-1',
      version: 3,
      authorId: 'author-1',
      authorUsername: 'bob',
      publishedAt: '2026-07-30T10:00:00Z'
    })
    expect(origin.installedAt).toBeGreaterThan(0)
  })

  // Republishing someone else's work must not rewrite who started it.
  it('carries the original creator down the chain', () => {
    const previous: AssetOrigin = {
      kind: 'widget',
      assetId: 'asset-1',
      rootId: 'root-1',
      version: 1,
      authorUsername: 'alice',
      originAuthorUsername: 'alice',
      installedAt: 1
    }
    const origin = useAssetPublish().originFromPublish('widget', result, 'bob', previous)
    expect(origin.originAuthorUsername).toBe('alice')
    expect(origin.authorUsername).toBe('bob')
  })

  it('falls back to the publisher when there is no ancestry', () => {
    expect(useAssetPublish().originFromPublish('screen', result, 'bob').originAuthorUsername).toBe('bob')
  })

  it('copies the feed post id when the publish created one', () => {
    const origin = useAssetPublish().originFromPublish('widget', { ...result, postId: 'post-9' }, 'bob')
    expect(origin.postId).toBe('post-9')
  })

  it('keeps the previous community post when this publish did not create one', () => {
    const previous: AssetOrigin = {
      kind: 'widget',
      assetId: 'asset-1',
      rootId: 'root-1',
      version: 1,
      authorUsername: 'bob',
      originAuthorUsername: 'bob',
      postId: 'post-old',
      installedAt: 1
    }
    const origin = useAssetPublish().originFromPublish('widget', result, 'bob', previous)
    expect(origin.postId).toBe('post-old')
  })
})

// The catalogue's connector facets are built from a STATIC scan, because library
// entries and screen payloads have no running instance to ask. A venue this build
// doesn't know must not become a facet nobody can filter by.
describe('connector detection', () => {
  it('keeps venue ids the app actually knows and drops the rest', () => {
    const code = `
      const a = await ctx.data.history({ provider: 'binance', symbol: 'BTCUSDT' })
      const b = await ctx.data.history({ provider: 'definitely-not-a-venue' })
    `
    expect(detectWidgetConnectors(code)).toEqual(['binance'])
  })

  it('finds nothing in code that names no provider', () => {
    expect(detectWidgetConnectors('export function render() {}')).toEqual([])
    expect(detectWidgetConnectors('')).toEqual([])
  })

  it('unions the venues across every widget of every screen, once each', () => {
    const screens: ScreenPayload[] = [
      {
        title: 'One',
        widgets: [
          { ref: 'w1', title: 'A', fx: 0, fy: 0, fw: 1, fh: 1, code: "ctx.data.history({ provider: 'binance' })" },
          { ref: 'w2', title: 'B', fx: 0, fy: 0, fw: 1, fh: 1, code: "ctx.data.history({ provider: 'binance' })" }
        ],
        groups: [],
        links: []
      },
      {
        title: 'Two',
        widgets: [
          { ref: 'w3', title: 'C', fx: 0, fy: 0, fw: 1, fh: 1, code: "ctx.data.history({ provider: 'kraken' })" }
        ],
        groups: [],
        links: []
      }
    ]
    expect(detectPayloadConnectors(screens).sort()).toEqual(['binance', 'kraken'])
  })
})
