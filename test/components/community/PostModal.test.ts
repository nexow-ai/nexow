// CommunityPostModal: "open post" without leaving the surface you are on. It is
// a v-model over a post id — set the id and it loads that post through the
// VIEWER's own session and renders the full interactive card; clear the id and
// it goes away. The states worth pinning down are the three it can be in
// (loading / post / gone), the author-name fallback chain, and the fact that
// dismissing the dialog reports the cleared id back to the owner.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { nextTick } from 'vue'
import { mockNuxtImport, mountSuspended } from '@nuxt/test-utils/runtime'
import { enableAutoUnmount, type VueWrapper } from '@vue/test-utils'
import PostModal from '~/components/community/PostModal.vue'
import { useMarketplacePanel } from '~/composables/ui-chrome/useMarketplacePanel'

enableAutoUnmount(afterEach)

const state = {
  post: null as Record<string, unknown> | null,
  author: null as Record<string, unknown> | null,
  media: [] as Array<Record<string, unknown>>,
  rows: {} as Record<string, unknown[]>,
  gate: null as Promise<void> | null,
  openGate: null as (() => void) | null
}

function hold() {
  state.gate = new Promise<void>((resolve) => { state.openGate = resolve })
}

function release() {
  state.openGate?.()
  state.gate = null
  state.openGate = null
}

async function settleQuery() {
  if (state.gate) await state.gate
}

function chain(table: string) {
  const links: Record<string, unknown> = {
    eq: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    maybeSingle: async () => {
      await settleQuery()
      return { data: table === 'profile_posts' ? state.post : state.author, error: null }
    },
    then: (...args: Parameters<Promise<unknown>['then']>) =>
      settleQuery()
        .then(() => ({
          data: table === 'profile_post_media' ? state.media : (state.rows[table] ?? []),
          error: null
        }))
        .then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => chain(table),
    insert: async () => ({ error: null }),
    delete: () => chain(table),
    update: () => chain(table)
  })),
  rpc: vi.fn(async () => ({ data: null, error: null })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)

function postRow(over: Record<string, unknown> = {}) {
  return {
    id: 'p-1',
    profile_id: 'u-1',
    body: 'a post worth opening',
    kind: 'text',
    artifact: null,
    visibility: 'public',
    like_count: 2,
    comment_count: 0,
    install_count: 0,
    pinned_at: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    ...over
  }
}

function authorRow(over: Record<string, unknown> = {}) {
  return {
    id: 'u-1',
    username: 'ada',
    display_name: 'Ada Lovelace',
    avatar_url: null,
    country_code: 'GB',
    accent_color: null,
    show_country_on_posts: false,
    show_accent_on_posts: false,
    profile_theme: null,
    ...over
  }
}

const settle = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
  await new Promise((resolve) => setTimeout(resolve, 0))
  await nextTick()
}

async function open(wrapper: VueWrapper, id = 'p-1') {
  await wrapper.setProps({ postId: id })
  await settle()
}

beforeEach(() => {
  state.post = postRow()
  state.author = authorRow()
  state.media = []
  state.rows = {}
  state.gate = null
  state.openGate = null
  vi.clearAllMocks()
})

describe('CommunityPostModal', () => {
  it('renders nothing at all while no post is selected', async () => {
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await settle()
    expect(wrapper.text()).toBe('')
    expect(document.body.querySelector('article')).toBeNull()
    expect(client.from).not.toHaveBeenCalled()
  })

  it('loads and renders the full post card for the selected id', async () => {
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await open(wrapper as unknown as VueWrapper)

    const article = document.body.querySelector('article')
    expect(article).toBeTruthy()
    expect(article!.textContent).toContain('a post worth opening')
    expect(article!.textContent).toContain('Ada Lovelace')
    // The interactive card is what the modal is for: likes and comments are live.
    expect(document.body.querySelector('button[aria-label="Like"]')).toBeTruthy()
  })

  // Beside the post on a wide screen, under it on a narrow one: one thread, in its own
  // column, never a second copy inside the card.
  it('shows the comments in their own column, not inside the card', async () => {
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await open(wrapper as unknown as VueWrapper)

    const rail = document.body.querySelector('[data-testid="post-comments-rail"]')
    expect(rail).toBeTruthy()
    expect(rail!.textContent).toContain('Comments')
    expect(rail!.querySelector('textarea')).toBeTruthy()
    expect(document.body.querySelector('article')!.querySelector('textarea')).toBeNull()
    // The row that puts them side by side from lg up.
    expect(rail!.parentElement!.classList.contains('lg:flex-row')).toBe(true)
  })

  it('shows a spinner while the post is still in flight', async () => {
    hold()
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await wrapper.setProps({ postId: 'p-1' })
    await nextTick()
    expect(document.body.querySelector('[aria-busy="true"]')).toBeTruthy()
    expect(document.body.querySelector('article')).toBeNull()

    release()
    await settle()
    expect(document.body.querySelector('article')).toBeTruthy()
    expect(document.body.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('says so when the post is gone (or the viewer may not see it)', async () => {
    state.post = null
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await open(wrapper as unknown as VueWrapper, 'missing')
    expect(document.body.textContent).toContain("This post doesn't exist or was deleted.")
    expect(document.body.querySelector('article')).toBeNull()
  })

  it('falls back from display name to handle to the anonymous name', async () => {
    state.author = authorRow({ display_name: null })
    const handle = await mountSuspended(PostModal, { props: { postId: null } })
    await open(handle as unknown as VueWrapper)
    expect(document.body.querySelector('article')!.textContent).toContain('ada')

    state.author = null
    const nameless = await mountSuspended(PostModal, { props: { postId: null } })
    await open(nameless as unknown as VueWrapper)
    const articles = document.body.querySelectorAll('article')
    expect(articles[articles.length - 1]!.textContent).toContain('Nexow user')
  })

  it('clears the card when the owner deselects the post', async () => {
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await open(wrapper as unknown as VueWrapper)
    expect(document.body.querySelector('article')).toBeTruthy()

    await wrapper.setProps({ postId: null })
    await settle()
    expect(document.body.querySelector('article')).toBeNull()
  })

  it('reports the cleared id back when the dialog is dismissed', async () => {
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await open(wrapper as unknown as VueWrapper)

    const close = document.body.querySelector('button[aria-label="Close"]') as HTMLButtonElement
    expect(close).toBeTruthy()
    close.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await settle()
    expect(wrapper.emitted('update:postId')).toContainEqual([null])
  })

  it('hands marketplace-backed widget posts to the listing page', async () => {
    useMarketplacePanel().closeMarketItem()
    state.post = postRow({
      kind: 'widget',
      artifact: {
        kind: 'widget',
        title: 'Listed',
        versions: [{ id: 'v1', prompt: '', code: 'export function render(){}', createdAt: 1 }],
        activeVersionId: 'v1',
        assetId: 'listing-42'
      }
    })
    const wrapper = await mountSuspended(PostModal, { props: { postId: null } })
    await open(wrapper as unknown as VueWrapper)
    expect(document.body.querySelector('article')).toBeNull()
    expect(useMarketplacePanel().marketItemId.value).toBe('listing-42')
    expect(wrapper.emitted('update:postId')).toContainEqual([null])
  })
})
