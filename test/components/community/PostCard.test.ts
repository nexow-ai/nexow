// Smoke tests for the shared post card — the one component every surface
// (community feed, profile pages, permalink) renders posts through.

import { describe, it, expect, vi } from 'vitest'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import PostCard from '~/components/community/PostCard.vue'
import { PROFILE_POST_INTERACTIONS_KEY } from '~/composables/account/useProfilePostInteractions'
import type { PostCardPost } from '~/types/profileFeed'

function post(over: Partial<PostCardPost> = {}): PostCardPost {
  return {
    id: 'post-1',
    profile_id: 'author-1',
    body: 'hello community',
    kind: 'text',
    artifact: null,
    like_count: 3,
    comment_count: 1,
    install_count: 0,
    view_count: 0,
    pinned_at: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    media: [],
    ...over
  }
}

describe('CommunityPostCard', () => {
  it('renders body, author and timestamp link to the permalink', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Ada', authorUsername: 'ada' }
    })
    expect(wrapper.text()).toContain('hello community')
    expect(wrapper.text()).toContain('Ada')
    expect(wrapper.find('a[href="/p/post-1"]').exists()).toBe(true)
  })

  it('shows the follow button in community context and emits follow', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Ada', showFollow: true, following: false }
    })
    const follow = wrapper.findAll('button').find((b) => b.text().includes('Follow'))
    expect(follow).toBeTruthy()
    await follow!.trigger('click')
    expect(wrapper.emitted('follow')).toHaveLength(1)
  })

  it('shows owner pin/delete controls only when editable, and the pinned badge', async () => {
    const readOnly = await mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Ada' }
    })
    expect(readOnly.find('button[aria-label="Pin post"]').exists()).toBe(false)
    expect(readOnly.find('button[aria-label="Delete post"]').exists()).toBe(false)

    const editable = await mountSuspended(PostCard, {
      props: { post: post({ pinned_at: '2026-07-02T00:00:00Z' }), authorName: 'Ada', editable: true }
    })
    expect(editable.find('button[aria-label="Unpin post"]').exists()).toBe(true)
    expect(editable.find('button[aria-label="Delete post"]').exists()).toBe(true)
    expect(editable.text()).toContain('Pinned')

    await editable.find('button[aria-label="Unpin post"]').trigger('click')
    expect(editable.emitted('pin')).toEqual([[false]])
    await editable.find('button[aria-label="Delete post"]').trigger('click')
    expect(editable.emitted('delete')).toHaveLength(1)
  })

  it('marks edited posts and hides interactions without the injected store', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: {
        post: post({ updated_at: '2026-07-01T01:00:00Z' }),
        authorName: 'Ada',
        interactive: true
      }
    })
    expect(wrapper.text()).toContain('edited')
    // interactive without a provided interactions store renders no like row
    expect(wrapper.find('button[aria-label="Like"]').exists()).toBe(false)
  })
})

// A PAID LISTING IN THE FEED — advertised, discussable, and not installable.
//
// This is the whole shape of the thing the marketplace sells being announced on a
// social network: the post is a post, so it can be liked, replied to and reshared like
// anything else, and none of that is allowed to become a way to get the widget. The
// two halves are tested together on purpose, because passing either one alone is a
// failure — a post that can't be liked isn't a post, and a post that can be installed
// from isn't a paywall.
//
// What makes it hold is that there is nothing here TO install: the server stores the
// locked preview on the post (migration 0104), so the code never leaves the server for
// an unpaid viewer. The card echoes that state rather than deciding it, which is why
// `locked` is read off the artifact and not computed from the price.
describe('CommunityPostCard — paid listings', () => {
  const stubs = {
    CommunityWidgetPreview: true,
    CommunityReactionBar: true,
    CommunityCommentThread: true,
    MarketplaceCheckoutModal: true,
    MarketplacePurchaseGateModal: true
  }

  const versions = [{ id: 'v1', prompt: 'desk', code: 'export function render(){}', createdAt: 1 }]

  function widgetPost(artifact: Record<string, unknown>) {
    return post({ kind: 'widget', body: 'shipped my order-flow desk', artifact })
  }

  const lockedArtifact = {
    kind: 'widget',
    title: 'BTC desk',
    versions: [],
    assetId: 'asset-1',
    rootId: 'root-1',
    locked: true,
    priceUsdc: 12
  }

  const freeArtifact = {
    kind: 'widget',
    title: 'BTC desk',
    versions,
    activeVersionId: 'v1',
    assetId: 'asset-2',
    rootId: 'root-2'
  }

  const mount = (artifact: Record<string, unknown>, provide?: Record<symbol, unknown>) =>
    mountSuspended(PostCard, {
      props: { post: widgetPost(artifact), authorName: 'Ada', interactive: true },
      global: { stubs, provide }
    })

  it('shrinks the focus stage on demand, pausing the preview, and grows it back', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: { post: widgetPost(freeArtifact), authorName: 'Ada', variant: 'focus', interactive: true },
      global: { stubs }
    })
    const frame = () => wrapper.find('community-widget-preview-stub').element.parentElement!.parentElement!
    expect(frame().className).toContain('max-w-[min(100%,45vh)]')
    expect(wrapper.find('community-widget-preview-stub').attributes('paused')).toBe('false')
    await wrapper.find('button[aria-label="Minimize preview"]').trigger('click')
    expect(frame().className).toContain('max-w-[min(100%,25vh)]')
    expect(wrapper.find('community-widget-preview-stub').attributes('paused')).toBe('true')
    await wrapper.find('button[aria-label="Expand preview"]').trigger('click')
    expect(frame().className).toContain('max-w-[min(100%,45vh)]')
  })

  it('shows a locked focus listing as its price and the lock, not a preview', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: { post: widgetPost(lockedArtifact), authorName: 'Ada', variant: 'focus', interactive: true },
      global: { stubs }
    })
    expect(wrapper.find('community-widget-preview-stub').exists()).toBe(false)
    expect(wrapper.text()).toContain('The creator sells this widget.')
    expect(wrapper.html()).toContain('i-lucide-lock')
    expect(wrapper.text()).toContain('Preview')
  })

  it('offers Save / Fork on a locked listing — they open the purchase gate', async () => {
    const wrapper = await mount(lockedArtifact)

    expect(wrapper.find('button[aria-label="Fork"]').exists()).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().trim() === 'Save')).toBe(true)
    expect(wrapper.findAll('button').some((b) => b.text().includes('Buy'))).toBe(false)
  })

  // The paywall is only worth as much as the code that isn't on the page: a sandbox
  // here would be running the thing being sold.
  it('mounts no widget sandbox while it is locked — there is no code to run', async () => {
    const locked = await mount(lockedArtifact)
    expect(locked.find('community-widget-preview-stub').exists()).toBe(false)

    const free = await mount(freeArtifact)
    expect(free.find('community-widget-preview-stub').exists()).toBe(true)
  })

  // Every widget wears the phone shape: in the feed it runs on a 9:16 stage centred
  // on a wash of its own picture (generated art without one), locked or not.
  it('runs the widget on a phone-shaped stage', async () => {
    const free = await mount({ ...freeArtifact, thumbnail: 'https://img.test/btc.png' })
    const stage = free.find('[data-testid="post-widget-stage"]')
    expect(stage.find('img.phone-backdrop').attributes('src')).toBe('https://img.test/btc.png')
    const phone = stage.find('.post-widget-phone')
    expect(phone.classes()).toContain('aspect-[9/16]')
    expect(phone.find('community-widget-preview-stub').classes()).toContain('size-full')

    const locked = await mount(lockedArtifact)
    const lockedStage = locked.find('[data-testid="post-widget-stage"]')
    expect(lockedStage.find('img.phone-backdrop').exists()).toBe(false)
    expect(lockedStage.attributes('style')).toContain('background')
    expect(lockedStage.find('.post-widget-phone').text()).toContain('USDC')
  })

  it('says what it costs and why, instead of failing silently', async () => {
    const wrapper = await mount(lockedArtifact)

    expect(wrapper.text()).toContain('12 USDC')
    expect(wrapper.text()).toContain('Buying pays them directly in USDC')
  })

  // The point of giving a listing a real post: locking the product must not lock the
  // conversation about it.
  it('keeps the post interactive — the paywall is on the install, not on the card', async () => {
    const wrapper = await mount(lockedArtifact, {
      [PROFILE_POST_INTERACTIONS_KEY as symbol]: {} as never
    })

    expect(wrapper.find('community-reaction-bar-stub').exists()).toBe(true)
  })

  it('hands a buyer who already owns it the ordinary Save / Fork actions', async () => {
    const wrapper = await mount({ ...freeArtifact, locked: false, priceUsdc: 12 })

    expect(wrapper.find('button[aria-label="Fork"]').exists()).toBe(true)
    expect(wrapper.text()).toContain('Owned')
  })

  it('leaves a free listing exactly as it was — no price, no dialog', async () => {
    const wrapper = await mount(freeArtifact)

    expect(wrapper.text()).not.toContain('USDC')
    expect(wrapper.find('marketplace-checkout-modal-stub').exists()).toBe(false)
    expect(wrapper.find('marketplace-purchase-gate-modal-stub').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Fork"]').exists()).toBe(true)
  })

  it('carries a purchase gate and checkout only where there is something to pay for', async () => {
    const wrapper = await mount(lockedArtifact)
    expect(wrapper.find('marketplace-purchase-gate-modal-stub').exists()).toBe(true)
    expect(wrapper.find('marketplace-checkout-modal-stub').exists()).toBe(true)
  })
})

describe('CommunityPostCard — focus (asset modal)', () => {
  const stubs = {
    CommunityWidgetPreview: true,
    CommunityReactionBar: true,
    CommunityCommentThread: true
  }

  it('matches the marketplace gallery: expandable square stage', async () => {
    const wrapper = await mountSuspended(PostCard, {
      props: {
        post: post({
          kind: 'widget',
          body: '',
          artifact: {
            kind: 'widget',
            title: 'Public Data Sources',
            versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
            activeVersionId: 'v1'
          }
        }),
        authorName: 'Alex',
        variant: 'focus',
        interactive: true
      },
      global: { stubs }
    })

    const root = wrapper.find('article')
    expect(root.classes()).toContain('flex')
    expect(root.classes()).toContain('flex-col')

    const preview = wrapper.find('community-widget-preview-stub')
    expect(preview.exists()).toBe(true)
    expect(preview.classes()).toContain('size-full')
    expect(preview.classes().some((c) => c.includes('min-h-['))).toBe(false)
    // A phone-shaped (9:16) stage, like every widget card.
    expect(preview.element.parentElement?.classList.contains('aspect-[9/16]')).toBe(true)
    // Boolean stub attrs land as the empty string when true.
    expect(preview.attributes()).toHaveProperty('eager')
    expect(preview.attributes()).toHaveProperty('compact')
    expect(wrapper.find('button[aria-label]').exists()).toBe(true)
  })

})

// The permalink (/p/<id>) renders the asset itself, full screen; the card beside it is
// everything AROUND the asset. Rendering the asset here too would boot a second sandbox
// for the same widget (and play the same video twice).
describe('CommunityPostCard — panel (permalink details)', () => {
  const stubs = {
    CommunityWidgetPreview: true,
    CommunityReactionBar: true,
    CommunityComments: true,
    CommunityPostLinkCard: true,
    MarketplaceAssetPostAttachment: true
  }

  const widgetArtifact = {
    kind: 'widget',
    title: 'Ninja Fruits',
    versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
    activeVersionId: 'v1'
  }

  const mountPanel = (over: Partial<PostCardPost>, props: Record<string, unknown> = {}) =>
    mountSuspended(PostCard, {
      props: { post: post(over), authorName: 'Alex', variant: 'panel', interactive: true, ...props },
      global: { stubs, provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: {} as never } }
    })

  it('leaves the widget to the stage — no sandbox, no Save / Fork of its own', async () => {
    const wrapper = await mountPanel({ kind: 'widget', artifact: widgetArtifact })
    expect(wrapper.find('community-widget-preview-stub').exists()).toBe(false)
    expect(wrapper.find('button[aria-label="Fork"]').exists()).toBe(false)
    // The counts still belong to the post.
    expect(wrapper.text()).toContain('1 versions')
  })

  it('leaves media, links and screens to the stage too', async () => {
    const media = await mountPanel({
      media: [{ id: 'm1', post_id: 'post-1', media_type: 'image', url: 'https://x.test/a.jpg', storage_path: null, position: 0, created_at: '' } as never]
    })
    expect(media.find('img[src="https://x.test/a.jpg"]').exists()).toBe(false)

    const link = await mountPanel({ kind: 'link', artifact: { kind: 'link', url: 'https://example.com', provider: 'web' } })
    expect(link.find('community-post-link-card-stub').exists()).toBe(false)

    const screen = await mountPanel({ kind: 'screen', artifact: { kind: 'screen', title: 'Desk' } })
    expect(screen.find('marketplace-asset-post-attachment-stub').exists()).toBe(false)
  })

  it('opens the thread — on the permalink the comments are the point', async () => {
    const wrapper = await mountPanel({})
    expect(wrapper.find('community-comments-stub').exists()).toBe(true)
  })

  it('drops the caption when the stage already shows it', async () => {
    const shown = await mountPanel({})
    expect(shown.text()).toContain('hello community')
    const hidden = await mountPanel({}, { hideBody: true })
    expect(hidden.text()).not.toContain('hello community')
  })

  it('lends its install path to the host (the page top bar)', async () => {
    const wrapper = await mountPanel({ kind: 'widget', artifact: { ...widgetArtifact, locked: true, priceUsdc: 7, assetId: 'a', rootId: 'r', versions: [] } })
    const api = wrapper.vm as unknown as { saveWidget: unknown, forkWidget: unknown, locked: boolean, priceUsdc: number }
    expect(typeof api.saveWidget).toBe('function')
    expect(typeof api.forkWidget).toBe('function')
    expect(api.locked).toBe(true)
    expect(api.priceUsdc).toBe(7)
  })
})

// The asset modals show the thread in a column beside the post (CommunityPostCommentsRail),
// so the card must not open a second copy inline — its comment button hands off instead.
describe('CommunityPostCard — thread shown by the host', () => {
  const stubs = {
    CommunityWidgetPreview: true,
    CommunityReactionBar: true,
    CommunityComments: true
  }

  const mountFocus = (props: Record<string, unknown> = {}) =>
    mountSuspended(PostCard, {
      props: { post: post(), authorName: 'Alex', variant: 'focus', interactive: true, ...props },
      global: { stubs, provide: { [PROFILE_POST_INTERACTIONS_KEY as symbol]: {} as never } }
    })

  it('renders no inline thread and hands the comment button to the host', async () => {
    const wrapper = await mountFocus({ externalComments: true })
    const bar = wrapper.findComponent({ name: 'CommunityReactionBar' })
    expect(bar.props('commentsActive')).toBe(true)

    bar.vm.$emit('comments')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('comments')).toHaveLength(1)
    expect(wrapper.find('community-comments-stub').exists()).toBe(false)
  })

  it('still toggles its own thread when the host shows none', async () => {
    const wrapper = await mountFocus()
    wrapper.findComponent({ name: 'CommunityReactionBar' }).vm.$emit('comments')
    await wrapper.vm.$nextTick()

    expect(wrapper.emitted('comments')).toBeUndefined()
    expect(wrapper.find('community-comments-stub').exists()).toBe(true)
  })
})

// What the widget talks to, before anyone installs it: a venue the viewer hasn't
// connected is flagged, a keyless one is not, and an arbitrary fetch shows as a custom source.
describe('CommunityPostCard — connectors', () => {
  const stubs = { CommunityWidgetPreview: true, CommunityReactionBar: true, CommunityCommentThread: true }
  const artifact = {
    kind: 'widget',
    title: 'FX desk',
    versions: [{ id: 'v1', prompt: '', code: "export function render(){ fetch('https://api.example.com/x') }", createdAt: 1 }],
    activeVersionId: 'v1',
    connectors: ['binance', 'oanda']
  }
  const mount = (variant: 'card' | 'focus') => mountSuspended(PostCard, {
    props: { post: post({ kind: 'widget', body: '', artifact }), authorName: 'Ada', variant, interactive: true },
    global: { stubs }
  })

  it('lists each source as a chip beside Save / Fork in focus, flagging the unconnected one', async () => {
    const wrapper = await mount('focus')
    const group = wrapper.find('[aria-label="Connections"]')
    const chips = group.findAll('button')
    expect(chips).toHaveLength(2)
    const [binance, oanda] = chips
    expect(binance!.classes()).not.toContain('text-warning')
    expect(oanda!.classes()).toContain('text-warning')
    expect(oanda!.html()).toContain('i-lucide-triangle-alert')
    expect(group.text()).toContain('Custom source')
  })

  it('stacks the sources as logos under the feed stage, with a dot on the unconnected one', async () => {
    const wrapper = await mount('card')
    const group = wrapper.find('[aria-label="Connections"]')
    const logos = group.findAll('button')
    expect(logos).toHaveLength(2)
    expect(logos.every((b) => !!b.attributes('aria-label'))).toBe(true)
    expect(logos[0]!.find('.bg-warning').exists()).toBe(false)
    expect(logos[1]!.find('.bg-warning').exists()).toBe(true)
    expect(group.html()).toContain('i-lucide-globe')
  })
})

// The focus modal shows a post's pictures and clips as a snap carousel: a picture opens
// the lightbox, and a sideways wheel steps one whole figure (pixel scrolling springs
// back off the snap points).
describe('CommunityPostCard — focus media', () => {
  const media = (i: number, media_type: 'image' | 'video') => ({
    id: `m${i}`, post_id: 'post-1', profile_id: 'author-1', url: `https://cdn/x${i}`, storage_path: `p/x${i}`,
    media_type, poster_url: media_type === 'video' ? 'https://cdn/poster.jpg' : null, position: i, created_at: '2026-07-01T00:00:00Z'
  })
  const mount = () => mountSuspended(PostCard, {
    props: { post: post({ kind: 'media', media: [media(0, 'image'), media(1, 'video')] }), authorName: 'Ada', variant: 'focus' },
    global: { stubs: { CommunityReactionBar: true, CommunityMediaLightbox: true } }
  })

  it('shows each item, opening a picture full size', async () => {
    const wrapper = await mount()
    expect(wrapper.find('img').attributes('alt')).toBe('Ada media 1: image')
    expect(wrapper.find('video').attributes('poster')).toBe('https://cdn/poster.jpg')
    expect(wrapper.find('community-media-lightbox-stub').exists()).toBe(false)
    await wrapper.find('button[aria-label="View full size"]').trigger('click')
    expect(wrapper.find('community-media-lightbox-stub').exists()).toBe(true)
  })

  it('steps one figure per sideways wheel, and leaves vertical scrolling alone', async () => {
    const wrapper = await mount()
    const rail = wrapper.find('figure').element.parentElement!
    Object.defineProperties(rail, { scrollWidth: { value: 1000 }, clientWidth: { value: 500 }, scrollLeft: { value: 0, writable: true } })
    const figures = [...rail.children] as HTMLElement[]
    figures.forEach((f, i) => Object.defineProperty(f, 'offsetLeft', { value: i * 500 }))
    const scrollTo = vi.fn()
    rail.scrollTo = scrollTo as typeof rail.scrollTo
    rail.dispatchEvent(new WheelEvent('wheel', { deltaY: 80, cancelable: true }))
    expect(scrollTo).not.toHaveBeenCalled()
    rail.dispatchEvent(new WheelEvent('wheel', { deltaX: 80, cancelable: true }))
    expect(scrollTo).toHaveBeenCalledWith({ left: 500, behavior: 'smooth' })
  })
})
