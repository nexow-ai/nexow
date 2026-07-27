import { describe, it, expect, afterEach } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PublishAssetModal from '~/components/marketplace/PublishAssetModal.vue'
import type { AssetOrigin } from '~/marketplace/assetTypes'

// Publishing must never surprise anyone about credit: before anything ships, the
// dialog states whether this is a NEW version of your own asset or a REMAKE of
// somebody else's — and in the remake case, who the lineage credits as the original
// creator. Identity, timestamp and version number are stamped by the server, so the
// dialog collects only the discovery metadata.
//
// The modal teleports its body to document.body.
const origin = (over: Partial<AssetOrigin> = {}): AssetOrigin => ({
  kind: 'screen',
  assetId: 'a2',
  rootId: 'a1',
  version: 2,
  authorId: 'u1',
  authorUsername: 'alice',
  originAuthorUsername: 'alice',
  installedAt: 1,
  ...over
})

function mount(props: Record<string, unknown>) {
  return mountSuspended(PublishAssetModal, {
    props: { open: true, kind: 'screen', title: 'BTC desk', widgetCount: 3, ...props }
  })
}

const bodyText = () => document.body.textContent ?? ''

afterEach(() => {
  document.body.innerHTML = ''
})

describe('MarketplacePublishAssetModal', () => {
  it('summarizes a first publication with no lineage banner', async () => {
    await mount({})
    expect(bodyText()).toContain('BTC desk')
    expect(bodyText()).toContain('3 widgets')
    expect(bodyText()).not.toContain('Remake of')
    expect(bodyText()).not.toContain('Update of your')
  })

  it('summarizes a workspace by its screens and widgets', async () => {
    await mount({ kind: 'workspace', title: 'Trading', widgetCount: 7, screenCount: 2 })
    expect(bodyText()).toContain('2 screens')
    expect(bodyText()).toContain('7 widgets')
  })

  it('names the creator the lineage credits when republishing someone else’s work', async () => {
    await mount({ origin: origin({ authorUsername: 'bob', originAuthorUsername: 'alice' }), originIsMine: false })
    expect(bodyText()).toContain('Remake of @bob')
    expect(bodyText()).toContain('v2')
    expect(bodyText()).toContain('@alice')
  })

  it('reads as an update — not a remake — when the parent version is your own', async () => {
    await mount({ origin: origin(), originIsMine: true })
    expect(bodyText()).toContain('Update of your v2')
    expect(bodyText()).not.toContain('Remake of')
  })

  it('emits the reviewed metadata, with tags normalized', async () => {
    const wrapper = await mount({
      description: 'A three-widget desk',
      category: 'markets',
      tags: ['btc', 'desk']
    })

    const inputs = [...document.body.querySelectorAll('input')] as HTMLInputElement[]
    const tagInput = inputs.find((i) => i.value.includes('btc'))!
    tagInput.value = ' #BTC, desk ; Desk, eth '
    tagInput.dispatchEvent(new Event('input'))
    await wrapper.vm.$nextTick()

    const publishButton = [...document.body.querySelectorAll('button')].find((b) =>
      (b.textContent ?? '').includes('Publish')
    )!
    publishButton.dispatchEvent(new Event('click'))
    await wrapper.vm.$nextTick()

    const emitted = wrapper.emitted('publish')
    expect(emitted).toBeTruthy()
    expect(emitted![0]![0]).toMatchObject({
      description: 'A three-widget desk',
      category: 'markets',
      // deduped, lowercased, '#' stripped
      tags: ['btc', 'desk', 'eth'],
      // The feed announcement is a deliberate opt-in — publishing lists the
      // asset in the marketplace only.
      shareToFeed: false
    })
  })
})
