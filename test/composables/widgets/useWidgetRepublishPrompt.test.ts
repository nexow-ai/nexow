import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useWidgetRepublishPrompt } from '~/composables/widgets/useWidgetRepublishPrompt'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetRecord } from '~/widgets/db'

const dbState = {
  record: null as WidgetRecord | null
}

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => dbState.record)
}))

const shareCanvasWidget = vi.fn(async () => {})
const shareCanvasCommunity = vi.fn(async () => {})
vi.mock('~/composables/marketplace/useShareHost', () => ({
  useShareHost: () => ({ shareCanvasWidget, shareCanvasCommunity })
}))

const originIsMine = vi.fn((origin: AssetOrigin | null | undefined) => origin?.authorId === 'me')
vi.mock('~/composables/marketplace/useShareDialog', () => ({
  useShareDialog: () => ({ originIsMine })
}))

function origin(over: Partial<AssetOrigin> = {}): AssetOrigin {
  return {
    kind: 'widget',
    authorId: 'me',
    authorUsername: 'ada',
    originAuthorUsername: 'ada',
    installedAt: 1,
    ...over
  }
}

function record(over: Partial<WidgetRecord> = {}): WidgetRecord {
  return {
    widgetId: 'w1',
    versions: [
      { id: 'v1', prompt: 'a', code: 'a', createdAt: 1 },
      { id: 'v2', prompt: 'b', code: 'b', createdAt: 2 }
    ],
    activeVersionId: 'v2',
    origin: origin({ assetId: 'a1', postId: 'p1' }),
    ...over
  }
}

function prompt(id = 'w1') {
  return useWidgetRepublishPrompt({ widgetId: id, title: 'Chart' })
}

beforeEach(() => {
  dbState.record = null
  vi.clearAllMocks()
})

describe('useWidgetRepublishPrompt', () => {
  it('stays closed when the widget was never published by this user', async () => {
    dbState.record = record({ origin: origin({ authorId: 'other', assetId: 'a1' }) })
    const api = prompt()
    await api.offer()
    expect(api.open.value).toBe(false)
  })

  it('stays closed on the first local version', async () => {
    dbState.record = record({
      versions: [{ id: 'v1', prompt: 'a', code: 'a', createdAt: 1 }],
      activeVersionId: 'v1'
    })
    const api = prompt()
    await api.offer()
    expect(api.open.value).toBe(false)
  })

  it('opens for the author after a later version when a listing or post exists', async () => {
    dbState.record = record()
    const api = prompt('offer-ok')
    await api.offer()
    expect(api.open.value).toBe(true)
    expect(api.hasMarketplace.value).toBe(true)
    expect(api.hasCommunity.value).toBe(true)
  })

  it('does not nag again for a version the author already dismissed', async () => {
    dbState.record = record()
    const api = prompt('offer-dismiss')
    await api.offer()
    expect(api.open.value).toBe(true)
    api.dismiss()
    expect(api.open.value).toBe(false)
    await api.offer()
    expect(api.open.value).toBe(false)
  })

  it('opens the marketplace share dialog from republish', async () => {
    dbState.record = record()
    const api = prompt('offer-market')
    await api.offer()
    api.republishMarketplace()
    expect(shareCanvasWidget).toHaveBeenCalledWith({ id: 'offer-market', title: 'Chart' })
    expect(api.open.value).toBe(false)
  })

  it('opens the community post preview from reshare', async () => {
    dbState.record = record()
    const api = prompt('offer-feed')
    await api.offer()
    api.reshareCommunity()
    expect(shareCanvasCommunity).toHaveBeenCalledWith({ id: 'offer-feed', title: 'Chart' })
    expect(api.open.value).toBe(false)
  })
})
