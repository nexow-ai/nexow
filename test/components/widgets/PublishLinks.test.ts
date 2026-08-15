import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ref } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import WidgetsPublishLinks from '~/components/widgets/PublishLinks.vue'
import type { AssetOrigin } from '~/marketplace/assetTypes'

const EN = JSON.parse(
  readFileSync(join(process.cwd(), 'i18n/locales/en/widget.json'), 'utf8')
).widget.publishLinks as { marketplace: string; community: string }

const dbState = {
  origin: null as AssetOrigin | null
}

vi.mock('~/widgets/db', () => ({
  getWidgetRecord: vi.fn(async () => (
    dbState.origin ? { origin: dbState.origin } : {}
  ))
}))

const openMarketItem = vi.fn()
vi.mock('~/composables/ui-chrome/useMarketplacePanel', () => ({
  useMarketplacePanel: () => ({
    openMarketItem,
    marketplaceOpen: ref(false),
    marketItemId: ref<string | null>(null)
  })
}))

const navigateTo = vi.fn()
mockNuxtImport('navigateTo', () => navigateTo)

function origin(over: Partial<AssetOrigin> = {}): AssetOrigin {
  return {
    kind: 'widget',
    authorUsername: 'ada',
    originAuthorUsername: 'ada',
    installedAt: 1,
    ...over
  }
}

function mount() {
  return mountSuspended(WidgetsPublishLinks, {
    props: { widgets: [{ id: 'w1', title: 'Chart' }] }
  })
}

beforeEach(() => {
  dbState.origin = null
  vi.clearAllMocks()
})

describe('WidgetsPublishLinks', () => {
  it('renders nothing when the widget has no published origin', async () => {
    const wrapper = await mount()
    expect(wrapper.find('button').exists()).toBe(false)
  })

  it('opens the marketplace listing from origin.assetId', async () => {
    dbState.origin = origin({ assetId: 'asset-9' })
    const wrapper = await mount()
    await vi.waitFor(() => expect(wrapper.findAll('button')).toHaveLength(1))

    const btn = wrapper.find(`[aria-label="${EN.marketplace}"]`)
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    expect(openMarketItem).toHaveBeenCalledWith('asset-9')
  })

  it('opens the community post from origin.postId', async () => {
    dbState.origin = origin({ postId: 'post-3' })
    const wrapper = await mount()
    await vi.waitFor(() => expect(wrapper.findAll('button')).toHaveLength(1))

    const btn = wrapper.find(`[aria-label="${EN.community}"]`)
    expect(btn.exists()).toBe(true)
    await btn.trigger('click')
    expect(navigateTo).toHaveBeenCalledWith('/p/post-3')
  })

  it('falls back to sourcePostId for an imported feed copy', async () => {
    dbState.origin = origin({ sourcePostId: 'post-imported' })
    const wrapper = await mount()
    await vi.waitFor(() => expect(wrapper.findAll('button')).toHaveLength(1))

    await wrapper.find(`[aria-label="${EN.community}"]`).trigger('click')
    expect(navigateTo).toHaveBeenCalledWith('/p/post-imported')
  })

  it('shows both links when the widget is listed and posted', async () => {
    dbState.origin = origin({ assetId: 'asset-9', postId: 'post-3' })
    const wrapper = await mount()
    await vi.waitFor(() => expect(wrapper.findAll('button')).toHaveLength(2))
    expect(wrapper.find(`[aria-label="${EN.marketplace}"]`).exists()).toBe(true)
    expect(wrapper.find(`[aria-label="${EN.community}"]`).exists()).toBe(true)
  })
})
