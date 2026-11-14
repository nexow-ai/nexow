// The single mounted share dialog for every surface that isn't a library panel —
// a widget on the canvas, a screen tab, a workspace square.
//
// It exists so those callers stay one-liners AND so the publish round trip is
// identical wherever the share started: same toast, same error copy, same
// lineage bookkeeping. The two things that would break that promise:
//
//   * PROJECTING THROUGH THE AUTHOR'S SCOPE. The caller supplies a `build(scope)`
//     that decides what actually leaves the device; ignoring the scope would ship
//     versions and conversations the author unticked.
//   * STAMPING ONLY ON SUCCESS. A stamp after a failed publish would claim the
//     entry is a version of an asset that does not exist, and the NEXT publish
//     would chain onto nothing.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref, type Ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import ShareHost from '~/components/marketplace/ShareHost.vue'
import { versionPicture, type VersionPicture } from '~/marketplace/versionPicture'

interface ShareRequest {
  kind: string
  title: string
  widgetCount?: number
  screenCount?: number
  summary?: string
  description?: string
  category?: string
  tags?: string[]
  origin?: Record<string, unknown> | null
  versionCount?: number
  chatCount?: number
  isWebsite?: boolean
  createdNote?: string
  picture?: VersionPicture
  build: (scope: unknown) => { payload: unknown, connectors: string[] }
  stamp?: (origin: unknown, meta: unknown) => Promise<void>
}

interface SharePostRequest {
  kind: string
  title: string
  url?: string
  imageUrl?: string
}

interface HostState {
  request: Ref<ShareRequest | null>
  open: Ref<boolean>
  postRequest: Ref<SharePostRequest | null>
  postOpen: Ref<boolean>
  publishResult: unknown
  publishError: string | null
  close: ReturnType<typeof vi.fn>
  closePost: ReturnType<typeof vi.fn>
  originIsMine: ReturnType<typeof vi.fn>
  publish: ReturnType<typeof vi.fn>
  originFromPublish: ReturnType<typeof vi.fn>
  openAuth: ReturnType<typeof vi.fn>
  build: ReturnType<typeof vi.fn>
  stamp: ReturnType<typeof vi.fn>
}

const { state, notify } = vi.hoisted(() => ({
  notify: vi.fn(),
  state: {
    publishResult: { assetId: 'a1', version: 3 },
    publishError: null,
    close: vi.fn(),
    closePost: vi.fn(),
    originIsMine: vi.fn(() => false),
    openAuth: vi.fn(),
    originFromPublish: vi.fn(() => ({ kind: 'widget', assetId: 'a1', version: 3 })),
    build: vi.fn(() => ({ payload: { kind: 'widget' }, connectors: ['binance'] })),
    stamp: vi.fn(async () => {})
  } as unknown as HostState
}))
// Typed the way useState types it (Ref<T>): a deep ref at runtime, but `ref<T>()`'s
// UnwrapRef would turn the picture's own refs into plain values in the type.
state.request = ref(null) as Ref<ShareRequest | null>
state.open = ref(true)
state.postRequest = ref<SharePostRequest | null>(null)
state.postOpen = ref(false)
state.publish = vi.fn(async (_input: Record<string, unknown>) =>
  ({ result: state.publishResult, error: state.publishError }))

vi.mock('~/utils/notify', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/utils/notify')>()),
  notify
}))

mockNuxtImport('useShareHost', () => () => ({
  request: state.request,
  open: state.open,
  close: state.close,
  postRequest: state.postRequest,
  postOpen: state.postOpen,
  closePost: state.closePost,
  originIsMine: state.originIsMine
}))
mockNuxtImport('useAssetPublish', () => () => ({
  publish: state.publish,
  publishing: ref(false),
  originFromPublish: state.originFromPublish
}))
mockNuxtImport('useShareDialog', () => () => ({
  savedWallet: ref(null),
  username: ref('ada')
}))
mockNuxtImport('useAuthModal', () => () => ({ openAuth: state.openAuth }))

const META = {
  description: 'A BTC chart',
  category: 'trading',
  subcategory: '',
  tags: ['btc'],
  body: 'look at this',
  listInMarketplace: true,
  shareToFeed: true,
  feedVisibility: 'public' as const,
  priceUsdc: 0,
  sellerWallet: null,
  media: [],
  scope: { versions: 'head', chat: false },
  royaltyBps: 0
}

const request = (over: Partial<ShareRequest> = {}): ShareRequest => ({
  kind: 'widget',
  title: 'BTC chart',
  widgetCount: 1,
  build: state.build as unknown as ShareRequest['build'],
  stamp: state.stamp as unknown as ShareRequest['stamp'],
  ...over
})

beforeEach(() => {
  state.request.value = request()
  state.open.value = true
  state.postRequest.value = null
  state.postOpen.value = false
  state.publishResult = { assetId: 'a1', version: 3 }
  state.publishError = null
  vi.clearAllMocks()
  state.build.mockReturnValue({ payload: { kind: 'widget' }, connectors: ['binance'] })
  state.originFromPublish.mockReturnValue({ kind: 'widget', assetId: 'a1', version: 3 })
  state.originIsMine.mockReturnValue(false)
})

const mount = () => mountSuspended(ShareHost, {
  global: { stubs: { CommunitySharePostModal: true } }
})
const modal = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findComponent({ name: 'MarketplaceShareAssetModal' })
const postModal = (w: Awaited<ReturnType<typeof mount>>) =>
  w.findComponent({ name: 'CommunitySharePostModal' })

async function publish(wrapper: Awaited<ReturnType<typeof mount>>, meta = META) {
  modal(wrapper).vm.$emit('publish', meta)
  await vi.waitFor(() => expect(state.publish).toHaveBeenCalled())
}

describe('MarketplaceShareHost', () => {
  // Mounted once beside the panels; with nothing to share it must be inert.
  it('renders nothing until a surface asks to share', async () => {
    state.request.value = null
    const wrapper = await mount()

    expect(modal(wrapper).exists()).toBe(false)
  })

  it('primes the dialog from whatever surface opened it', async () => {
    state.request.value = request({
      kind: 'screen',
      title: 'Markets',
      widgetCount: 4,
      screenCount: 1,
      summary: 'A screen',
      description: 'desc',
      category: 'trading',
      tags: ['btc'],
      versionCount: 2,
      chatCount: 5
    })
    const wrapper = await mount()

    expect(modal(wrapper).props()).toMatchObject({
      kind: 'screen',
      title: 'Markets',
      widgetCount: 4,
      screenCount: 1,
      summary: 'A screen',
      versionCount: 2,
      chatCount: 5
    })
  })

  // The Sell dialog confirms the picture the listing card will be: the stored preview at
  // once, better ones as they land, and Retake for a new one.
  it('hands the dialog the version picture as it improves, with its number', async () => {
    let land: (value: string | null) => void = () => {}
    state.request.value = request({
      picture: versionPicture({
        stored: 'data:image/jpeg;base64,b2xk',
        capture: () => new Promise((resolve) => { land = resolve }),
        autoCapture: 'always',
        version: 4
      })
    })
    const wrapper = await mount()

    expect(modal(wrapper).props()).toMatchObject({
      thumbnail: 'data:image/jpeg;base64,b2xk',
      thumbnailPending: true,
      versionNumber: 4,
      canRetakeThumbnail: true
    })

    land('data:image/jpeg;base64,bmV3')
    await vi.waitFor(() => expect(modal(wrapper).props('thumbnailPending')).toBe(false))
    expect(modal(wrapper).props('thumbnail')).toBe('data:image/jpeg;base64,bmV3')
  })

  it('retakes the picture when the dialog asks', async () => {
    const capture = vi.fn(async () => 'data:image/jpeg;base64,bmV3')
    state.request.value = request({ picture: versionPicture({ capture }) })
    const wrapper = await mount()

    modal(wrapper).vm.$emit('retakeThumbnail')
    await vi.waitFor(() => expect(modal(wrapper).props('thumbnail')).toBe('data:image/jpeg;base64,bmV3'))
    expect(capture).toHaveBeenCalledTimes(1)
  })

  it('sends no picture props for a request without one', async () => {
    const wrapper = await mount()
    expect(modal(wrapper).props()).toMatchObject({
      thumbnail: null,
      thumbnailPending: false,
      versionNumber: null,
      canRetakeThumbnail: false
    })
  })

  // Requests that predate the version/chat counts must not send `undefined` into
  // the dialog's scope pickers.
  it('defaults the opt-in counts to zero', async () => {
    const wrapper = await mount()

    expect(modal(wrapper).props('versionCount')).toBe(0)
    expect(modal(wrapper).props('chatCount')).toBe(0)
  })

  it('forwards a website widget so the dialog can hide the shelf', async () => {
    state.request.value = request({ isWebsite: true })
    const wrapper = await mount()

    expect(modal(wrapper).props('isWebsite')).toBe(true)
  })

  it('opens the community post preview instead of the shelf for a starter', async () => {
    state.request.value = null
    state.open.value = false
    state.postRequest.value = { kind: 'website', title: 'example.com', url: 'https://example.com/' }
    state.postOpen.value = true
    const wrapper = await mount()

    expect(modal(wrapper).exists()).toBe(false)
    expect(postModal(wrapper).exists()).toBe(true)
    expect(postModal(wrapper).props('open')).toBe(true)
    expect(postModal(wrapper).props('request')).toMatchObject({ kind: 'website', url: 'https://example.com/' })
  })

  it('closes the post preview through the host when the dialog is dismissed', async () => {
    state.request.value = null
    state.open.value = false
    state.postRequest.value = { kind: 'image', title: 'Mood', imageUrl: 'https://cdn.example/mood.png' }
    state.postOpen.value = true
    const wrapper = await mount()

    postModal(wrapper).vm.$emit('update:open', false)
    expect(state.closePost).toHaveBeenCalled()
    expect(state.close).not.toHaveBeenCalled()
  })

  it('closes through the host when the dialog is dismissed', async () => {
    const wrapper = await mount()

    modal(wrapper).vm.$emit('update:open', false)
    expect(state.close).toHaveBeenCalled()
  })

  it('does not close on an open event', async () => {
    const wrapper = await mount()

    modal(wrapper).vm.$emit('update:open', true)
    expect(state.close).not.toHaveBeenCalled()
  })

  describe('publishing', () => {
    // What isn't ticked never leaves the device — the caller's build() is the
    // only thing that knows how to project it.
    it('asks the caller to build the payload for the chosen scope', async () => {
      const wrapper = await mount()
      await publish(wrapper)

      expect(state.build).toHaveBeenCalledWith(META.scope)
      expect(state.publish).toHaveBeenCalledWith(expect.objectContaining({
        kind: 'widget',
        // Filed under the category the author confirmed in the dialog — on the
        // artifact as well as the listing column.
        payload: { kind: 'widget', category: 'trading' },
        category: 'trading',
        connectors: ['binance'],
        description: 'A BTC chart',
        tags: ['btc'],
        listInMarketplace: true,
        shareToFeed: true,
        feedVisibility: 'public'
      }))
    })

    // The canvas build snapshots the widget's stored (model-written) category; the
    // dialog's answer must win, or the listing column and the feed card would file
    // the same widget in two places.
    it('overrides the built widget payload\'s category with the author\'s pick', async () => {
      state.build.mockReturnValue({ payload: { kind: 'widget', category: 'other' }, connectors: [] })
      const wrapper = await mount()
      await publish(wrapper, { ...META, category: 'news' })

      expect(state.publish).toHaveBeenCalledWith(expect.objectContaining({
        category: 'news',
        payload: { kind: 'widget', category: 'news' }
      }))
    })

    it('leaves a screen\'s payload as built', async () => {
      state.request.value = request({ kind: 'screen' })
      state.build.mockReturnValue({ payload: { kind: 'screen', widgets: [] }, connectors: [] })
      const wrapper = await mount()
      await publish(wrapper)

      expect(state.publish).toHaveBeenCalledWith(expect.objectContaining({
        payload: { kind: 'screen', widgets: [] }
      }))
    })

    it('publishes a fresh asset with no parent', async () => {
      const wrapper = await mount()
      await publish(wrapper)

      expect(state.publish).toHaveBeenCalledWith(expect.objectContaining({
        parentAssetId: null,
        sourcePostId: null
      }))
    })

    // A remake must chain onto the asset it came from rather than starting a
    // second lineage of the same thing.
    it('continues the lineage of something that came from the marketplace', async () => {
      const origin = { assetId: 'a-old', sourcePostId: 'p-old', version: 2 }
      state.request.value = request({ origin })
      const wrapper = await mount()
      await publish(wrapper)

      expect(state.publish).toHaveBeenCalledWith(expect.objectContaining({
        parentAssetId: 'a-old',
        sourcePostId: 'p-old'
      }))
      expect(state.originFromPublish).toHaveBeenCalledWith('widget', state.publishResult, 'ada', origin)
    })

    it('hands the new origin back to the caller to store', async () => {
      const wrapper = await mount()
      await publish(wrapper)
      await vi.waitFor(() => expect(state.stamp).toHaveBeenCalled())

      expect(state.stamp).toHaveBeenCalledWith(
        { kind: 'widget', assetId: 'a1', version: 3 },
        META
      )
    })

    // Not every surface has somewhere to store provenance (a one-off canvas
    // widget); the publish still has to succeed.
    it('publishes fine for a caller with nothing to stamp', async () => {
      state.request.value = request({ stamp: undefined })
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'success' })))
    })

    it('confirms with the version that was published and closes', async () => {
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'success', title: expect.stringContaining('3') })))
      expect(state.close).toHaveBeenCalled()
    })

    // Some surfaces create something as a side effect (a library entry); the
    // toast is where that gets mentioned.
    it('mentions what the share created, when the caller says so', async () => {
      state.request.value = request({ createdNote: 'Also saved to your library' })
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ description: 'Also saved to your library' })))
    })

    it('leaves the note off when there is nothing extra to say', async () => {
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(notify).toHaveBeenCalled())
      expect(notify.mock.calls.at(-1)![0]).not.toHaveProperty('description')
    })
  })

  describe('when publishing fails', () => {
    // A session that expired between opening the dialog and submitting.
    it('sends a signed-out author to auth rather than a generic error', async () => {
      state.publishError = 'notSignedIn'
      state.publishResult = null
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(state.openAuth).toHaveBeenCalledWith('email'))
      expect(notify).not.toHaveBeenCalled()
    })

    // A stamp after a failed publish would claim a version of an asset that does
    // not exist, and the next publish would chain onto nothing.
    it('stamps nothing and keeps the dialog open', async () => {
      state.publishError = 'failed'
      state.publishResult = null
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'error' })))
      expect(state.stamp).not.toHaveBeenCalled()
      expect(state.close).not.toHaveBeenCalled()
    })

    // The server can reject with no error string at all.
    it('still explains itself when the failure is unnamed', async () => {
      state.publishError = null
      state.publishResult = null
      const wrapper = await mount()
      await publish(wrapper)

      await vi.waitFor(() => expect(notify).toHaveBeenCalledWith(
        expect.objectContaining({ level: 'error' })))
    })
  })

  it('tells the dialog whether the parent version is the author\'s own', async () => {
    state.originIsMine.mockReturnValue(true)
    const wrapper = await mount()

    expect(modal(wrapper).props('originIsMine')).toBe(true)
  })
})
