// Dashboard sharing, owner side. The published row is what a KEYLESS visitor
// sees, so the interesting behaviour is the classification that rides with it:
// a widget that needs the owner's API keys is published as a frozen snapshot
// (thumbnail baked in) rather than as live code that would greet a visitor with
// "Connect Binance". Everything else — slug collisions, republish-in-place,
// signed-out refusal — exists to keep one screen's public URL stable.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useSharedScreens } from '~/composables/share/useSharedScreens'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import type { SharedScreenRow, SharedScreenWidgetMeta } from '~/types/sharedScreens'
import type { ScreenPayload } from '~/marketplace/assetTypes'

const { captureScreen, detectMode, getThumbnail } = vi.hoisted(() => ({
  captureScreen: vi.fn(),
  detectMode: vi.fn(),
  getThumbnail: vi.fn()
}))

// Capture and code-scanning have their own suites; here they are dials, so a case
// can say "this screen has one keyed widget" without hand-writing widget source.
vi.mock('~/marketplace/capture', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/marketplace/capture')>()),
  captureScreen
}))
vi.mock('~/utils/share/sharedScreens', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/share/sharedScreens')>()),
  detectWidgetShareMode: detectMode
}))
vi.mock('~/widgets/db', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/widgets/db')>()),
  getThumbnail
}))

interface Op { kind: string, table: string, arg?: unknown, filter?: string }

const state = {
  ops: [] as Op[],
  rows: [] as SharedScreenRow[],
  selectError: null as { message: string } | null,
  writeError: null as { message: string } | null,
  /** What insert/update resolve with (defaults to the written row). */
  written: null as SharedScreenRow | null
}

function makeChain(table: string) {
  const mine = table === 'shared_screens'
  const record = (op: Op) => { if (mine) state.ops.push(op) }
  const stamp = (v: string) => { if (mine) { const last = state.ops.at(-1); if (last) last.filter = v } }

  const chain = {
    select: () => chain,
    eq: (_c: string, v: string) => {
      stamp(v)
      return chain
    },
    order: () => Promise.resolve({ data: state.selectError ? null : state.rows, error: state.selectError }),
    single: () => Promise.resolve({
      data: state.writeError ? null : state.written,
      error: state.writeError
    }),
    insert: (arg: unknown) => {
      record({ kind: 'insert', table, arg })
      return chain
    },
    update: (arg: unknown) => {
      record({ kind: 'update', table, arg })
      return chain
    },
    delete: () => {
      record({ kind: 'delete', table })
      return {
        eq: (_c: string, v: string) => {
          stamp(v)
          return Promise.resolve({ error: state.writeError })
        }
      }
    }
  }
  return chain
}

// Signed in, the booted app's own plugins share this client, so only
// `shared_screens` traffic is recorded and only they get a real channel.
const inertChannel: { on: () => typeof inertChannel, subscribe: () => typeof inertChannel } = {
  on: () => inertChannel,
  subscribe: () => inertChannel
}

const client = {
  from: vi.fn((table: string) => {
    if (table === 'shared_screens') state.ops.push({ kind: 'from', table })
    return makeChain(table)
  }),
  channel: vi.fn(() => inertChannel),
  removeChannel: vi.fn(),
  // Signing the user in above wakes the real auth plugin, which reaches for the
  // session to re-seal it. A stub without `auth` fails that as an unhandled
  // rejection outside any test — the file goes red with every test passing.
  auth: { getSession: vi.fn(async () => ({ data: { session: null }, error: null })) }
}

const auth = {
  userId: ref<string | null>('u1'),
  isAuthenticated: ref(true),
  profile: ref<{ username: string | null } | null>({ username: 'ada' })
}

const thumbs = {
  thumbnailFor: vi.fn<(ref: string) => string | undefined>(),
  captureThumbnailFor: vi.fn<(ref: string, o?: unknown) => Promise<string | null>>()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useSupabaseUser', () => () => ref({ sub: 'u1' }))
mockNuxtImport('useAuth', () => () => auth)
mockNuxtImport('useWidgetThumbnails', () => () => thumbs)

const THUMB = 'data:image/png;base64,AAA'

function dashboard(over: Partial<Dashboard> = {}): Dashboard {
  return { id: 'screen-1', name: 'My Desk', widgets: [], ...over }
}

function payload(refs: string[]): ScreenPayload {
  return {
    title: 'My Desk',
    widgets: refs.map(ref => ({ ref, title: ref, fx: 0, fy: 0, fw: 1, fh: 1, code: `// ${ref}` })),
    groups: [],
    links: []
  }
}

function shareRow(over: Partial<SharedScreenRow> = {}): SharedScreenRow {
  return {
    id: 'row-1',
    profile_id: 'u1',
    screen_id: 'screen-1',
    slug: 'my-desk',
    title: 'My Desk',
    payload: null,
    widget_meta: {},
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-08-01T00:00:00.000Z',
    ...over
  }
}

/** The widget_meta an insert/update was called with. */
function writtenMeta(): SharedScreenWidgetMeta {
  const op = state.ops.findLast(o => o.kind === 'insert' || o.kind === 'update')
  return (op?.arg as { widget_meta: SharedScreenWidgetMeta }).widget_meta
}

describe('useSharedScreens', () => {
  beforeEach(() => {
    const s = useSharedScreens()
    s.shares.value = []
    useState<string | null>('nexow-shared-screens-owner').value = null
    state.ops = []
    state.rows = []
    state.selectError = null
    state.writeError = null
    state.written = shareRow()
    auth.userId.value = 'u1'
    auth.profile.value = { username: 'ada' }
    vi.clearAllMocks()
    captureScreen.mockResolvedValue(payload(['w1']))
    detectMode.mockReturnValue({ mode: 'static', keyedVenues: [], venues: [] })
    getThumbnail.mockResolvedValue(undefined)
    thumbs.thumbnailFor.mockReturnValue(undefined)
    thumbs.captureThumbnailFor.mockResolvedValue(null)
  })

  describe('loadOwn', () => {
    it('loads the account’s own rows once', async () => {
      state.rows = [shareRow()]
      const s = useSharedScreens()

      expect(await s.loadOwn()).toEqual({})
      expect(s.shares.value).toHaveLength(1)

      // Already loaded for this owner — no second round trip.
      const before = state.ops.length
      await s.loadOwn()
      expect(state.ops).toHaveLength(before)
    })

    it('reloads after an account switch', async () => {
      state.rows = [shareRow()]
      const s = useSharedScreens()
      await s.loadOwn()

      auth.userId.value = 'u2'
      await s.loadOwn()

      expect(state.ops.filter(o => o.kind === 'from')).toHaveLength(2)
    })

    it('clears the list when signed out and never queries', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow()]
      auth.userId.value = null

      expect(await s.loadOwn()).toEqual({})
      expect(s.shares.value).toEqual([])
      expect(state.ops).toEqual([])
    })

    it('surfaces a load failure without clearing what is on screen', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow({ id: 'kept' })]
      state.selectError = { message: 'db down' }

      expect(await s.loadOwn()).toEqual({ error: 'db down' })
      expect(s.shares.value.map(r => r.id)).toEqual(['kept'])
      expect(s.loading.value).toBe(false)
    })
  })

  describe('classification', () => {
    // The whole point of the share: a widget needing the owner's key ships as a
    // frozen picture, never as code that will fail in a stranger's browser.
    it('snapshots a keyed widget with a thumbnail and its venues', async () => {
      detectMode.mockReturnValue({ mode: 'snapshot', keyedVenues: ['binance'], venues: ['binance'] })
      thumbs.thumbnailFor.mockReturnValue(THUMB)

      await useSharedScreens().share(dashboard())

      const meta = writtenMeta()
      expect(meta.w1).toMatchObject({ mode: 'snapshot', thumb: THUMB, venues: ['binance'] })
      expect(typeof meta.w1!.capturedAt).toBe('string')
    })

    // Freshest first: the live capture store, then the persisted store, then a
    // live capture of the mounted widget.
    it('falls back to the persisted thumbnail, then to a live capture', async () => {
      detectMode.mockReturnValue({ mode: 'snapshot', keyedVenues: ['binance'], venues: ['binance'] })
      getThumbnail.mockResolvedValue({ dataUrl: 'data:image/png;base64,DB' })

      await useSharedScreens().share(dashboard())
      expect(writtenMeta().w1!.thumb).toBe('data:image/png;base64,DB')

      state.ops = []
      getThumbnail.mockResolvedValue(undefined)
      thumbs.captureThumbnailFor.mockResolvedValue('data:image/png;base64,LIVE')

      await useSharedScreens().share(dashboard())
      expect(writtenMeta().w1!.thumb).toBe('data:image/png;base64,LIVE')
    })

    // No thumbnail anywhere is not a reason to refuse the share — the viewer
    // shows a placeholder instead.
    it('publishes a keyed widget with no thumbnail at all', async () => {
      detectMode.mockReturnValue({ mode: 'snapshot', keyedVenues: ['binance'], venues: ['binance'] })

      const { row, error } = await useSharedScreens().share(dashboard())

      expect(error).toBeUndefined()
      expect(row).toBeTruthy()
      expect(writtenMeta().w1).toEqual({ mode: 'snapshot', venues: ['binance'] })
    })

    it('leaves a keyless widget live, with no thumbnail', async () => {
      detectMode.mockReturnValue({ mode: 'live', keyedVenues: [], venues: ['coingecko'] })

      await useSharedScreens().share(dashboard())

      expect(writtenMeta().w1).toEqual({ mode: 'live' })
      expect(thumbs.captureThumbnailFor).not.toHaveBeenCalled()
    })

    it('classifies every widget on the screen', async () => {
      captureScreen.mockResolvedValue(payload(['w1', 'w2']))
      detectMode
        .mockReturnValueOnce({ mode: 'snapshot', keyedVenues: ['binance'], venues: ['binance'] })
        .mockReturnValueOnce({ mode: 'static', keyedVenues: [], venues: [] })

      await useSharedScreens().share(dashboard())

      expect(Object.keys(writtenMeta()).sort()).toEqual(['w1', 'w2'])
    })
  })

  describe('share', () => {
    it('inserts a row under a slug derived from the screen name', async () => {
      const s = useSharedScreens()

      const { row } = await s.share(dashboard({ name: 'Crypto Desk' }))

      const insert = state.ops.find(o => o.kind === 'insert')!
      expect(insert.arg).toMatchObject({ profile_id: 'u1', screen_id: 'screen-1', slug: 'crypto-desk', title: 'Crypto Desk' })
      expect(row).toBeTruthy()
      expect(s.shares.value).toHaveLength(1)
    })

    // Two screens can carry the same name; their public URLs cannot collide.
    it('deduplicates the slug against what is already shared', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow({ slug: 'crypto-desk' }), shareRow({ id: 'row-2', slug: 'crypto-desk-2' })]

      await s.share(dashboard({ name: 'Crypto Desk' }))

      expect((state.ops.find(o => o.kind === 'insert')!.arg as { slug: string }).slug).toBe('crypto-desk-3')
    })

    it('falls back to the slug when the screen has no usable name', async () => {
      await useSharedScreens().share(dashboard({ name: '   ' }))

      const arg = state.ops.find(o => o.kind === 'insert')!.arg as { slug: string, title: string }
      expect(arg.slug).toBe('screen')
      expect(arg.title).toBe('screen')
    })

    // An empty screen has nothing to publish; the caller shows a hint instead of
    // creating a dead public URL.
    it('refuses a screen with nothing on it', async () => {
      captureScreen.mockResolvedValue(null)

      expect(await useSharedScreens().share(dashboard())).toEqual({ error: 'emptyScreen' })
      expect(state.ops.some(o => o.kind === 'insert')).toBe(false)
    })

    it('refuses to publish while signed out', async () => {
      auth.userId.value = null
      expect(await useSharedScreens().share(dashboard())).toEqual({ error: 'notSignedIn' })
      expect(state.ops).toEqual([])
    })

    it('reports an insert failure and clears the publishing flag', async () => {
      state.writeError = { message: 'RLS' }
      const s = useSharedScreens()

      expect(await s.share(dashboard())).toEqual({ error: 'RLS' })
      expect(s.publishing.value).toBe(false)
      expect(s.shares.value).toEqual([])
    })
  })

  describe('republish', () => {
    // Same row, same slug — the URL someone bookmarked keeps working.
    it('updates in place without touching the slug', async () => {
      const s = useSharedScreens()
      const existing = shareRow({ slug: 'my-desk' })
      s.shares.value = [existing]
      state.written = shareRow({ slug: 'my-desk', title: 'Renamed' })

      const { row } = await s.republish(dashboard({ name: 'Renamed' }))

      const update = state.ops.find(o => o.kind === 'update')!
      expect(update.filter).toBe('row-1')
      expect(update.arg).not.toHaveProperty('slug')
      expect((update.arg as { title: string }).title).toBe('Renamed')
      expect(row?.title).toBe('Renamed')
      expect(s.shares.value).toHaveLength(1)
      expect(s.shares.value[0]!.title).toBe('Renamed')
    })

    it('publishes for the first time when the screen was never shared', async () => {
      await useSharedScreens().republish(dashboard())
      expect(state.ops.some(o => o.kind === 'insert')).toBe(true)
      expect(state.ops.some(o => o.kind === 'update')).toBe(false)
    })

    it('keeps the previous title when the screen name is blanked', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow({ title: 'Original' })]

      await s.republish(dashboard({ name: '   ' }))

      expect((state.ops.find(o => o.kind === 'update')!.arg as { title: string }).title).toBe('Original')
    })

    it('refuses while signed out', async () => {
      auth.userId.value = null
      expect(await useSharedScreens().republish(dashboard())).toEqual({ error: 'notSignedIn' })
    })

    it('reports an update failure and clears the publishing flag', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow()]
      state.writeError = { message: 'conflict' }

      expect(await s.republish(dashboard())).toEqual({ error: 'conflict' })
      expect(s.publishing.value).toBe(false)
    })
  })

  describe('unshare', () => {
    it('deletes the row and drops it from the list', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow(), shareRow({ id: 'row-2', screen_id: 'screen-2' })]

      expect(await s.unshare('screen-1')).toEqual({})

      expect(state.ops.find(o => o.kind === 'delete')?.filter).toBe('row-1')
      expect(s.shares.value.map(r => r.id)).toEqual(['row-2'])
    })

    it('is a no-op for a screen that was never shared', async () => {
      const s = useSharedScreens()
      expect(await s.unshare('screen-9')).toEqual({})
      expect(state.ops).toEqual([])
    })

    it('keeps the row listed when the delete fails', async () => {
      const s = useSharedScreens()
      s.shares.value = [shareRow()]
      state.writeError = { message: 'denied' }

      expect(await s.unshare('screen-1')).toEqual({ error: 'denied' })
      expect(s.shares.value).toHaveLength(1)
    })
  })

  describe('public URL', () => {
    it('builds the handle + slug path visitors open', () => {
      const url = useSharedScreens().publicUrlFor(shareRow({ slug: 'my-desk' }))
      expect(url.endsWith('/ada/d/my-desk')).toBe(true)
    })

    // Without a handle there is no address to give out — better an empty string
    // the caller can gate on than a broken link.
    it('returns nothing until the profile has a handle', () => {
      auth.profile.value = { username: null }
      expect(useSharedScreens().publicUrlFor(shareRow())).toBe('')

      auth.profile.value = null
      expect(useSharedScreens().publicUrlFor(shareRow())).toBe('')
    })
  })

  it('shares one list across composable instances', () => {
    useSharedScreens().shares.value = [shareRow({ id: 'shared' })]
    expect(useSharedScreens().shareFor('screen-1')?.id).toBe('shared')
  })
})
