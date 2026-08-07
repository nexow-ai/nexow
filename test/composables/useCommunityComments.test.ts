// useCommunityComments: the two write paths the thread owns.
//  - edit: trims, refuses empty bodies, enforces the shared 1-hour window
//    client-side, patches the loaded thread on success, leaves it untouched on
//    failure.
//  - toggleLike: optimistic — the heart and the count move before the write
//    lands and roll back together if it fails. The DB stores only the aggregate
//    count, so the viewer's own flag is a separate lookup per loaded window.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { useCommunityComments } from '~/composables/community/useCommunityComments'
import type { CommunityComment } from '~/types/profileFeed'

const state = {
  commentRows: [] as unknown[],
  /** Rows profile_post_comment_likes returns for the viewer. */
  viewerLikes: [] as Array<{ comment_id: string }>,
  writeError: null as { message: string } | null,
  writes: [] as Array<{ table: string, op: 'insert' | 'update' | 'delete', values?: unknown }>
}

function reset() {
  state.commentRows = []
  state.viewerLikes = []
  state.writeError = null
  state.writes = []
}

/** Awaitable filter chain covering the select/update shapes the composable uses. */
function chain(result: () => { data?: unknown, error: unknown }) {
  const promise = () => Promise.resolve(result())
  const links: Record<string, unknown> = {
    eq: () => links,
    lt: () => links,
    in: () => links,
    order: () => links,
    limit: () => links,
    then: (...args: Parameters<Promise<unknown>['then']>) => promise().then(...args)
  }
  return links
}

const client = {
  from: vi.fn((table: string) => ({
    select: () => chain(() => ({
      data: table === 'profile_post_comments'
        ? state.commentRows
        : table === 'profile_post_comment_likes' ? state.viewerLikes : [],
      error: null
    })),
    update: (values: unknown) => {
      state.writes.push({ table, op: 'update', values })
      return chain(() => ({ error: state.writeError }))
    },
    insert: (values: unknown) => {
      state.writes.push({ table, op: 'insert', values })
      return chain(() => ({ error: state.writeError }))
    },
    delete: () => {
      state.writes.push({ table, op: 'delete' })
      return chain(() => ({ error: state.writeError }))
    }
  })),
  channel: vi.fn(() => ({ on: vi.fn().mockReturnThis(), subscribe: vi.fn() })),
  removeChannel: vi.fn()
}

mockNuxtImport('useSupabaseClient', () => () => client)
mockNuxtImport('useAuth', () => () => ({ userId: ref('viewer-1') }))

function commentRow(id: string, over: Partial<CommunityComment> = {}) {
  const createdAt = over.created_at ?? new Date(Date.now() - 60_000).toISOString()
  return {
    id,
    post_id: 'post-1',
    profile_id: 'viewer-1',
    parent_id: null,
    body: `comment ${id}`,
    like_count: 0,
    created_at: createdAt,
    updated_at: over.updated_at ?? createdAt,
    ...over
  }
}

describe('useCommunityComments', () => {
  beforeEach(() => {
    reset()
    vi.clearAllMocks()
  })

  it('edit trims the body, writes the update and patches the loaded comment', async () => {
    state.commentRows = [commentRow('a')]
    const thread = useCommunityComments('post-1')
    await thread.load()
    const comment = thread.comments.value[0]!

    const { error } = await thread.edit(comment, '  updated body  ')
    expect(error).toBeUndefined()
    const write = state.writes.find((w) => w.op === 'update')
    expect(write?.table).toBe('profile_post_comments')
    expect((write?.values as { body: string }).body).toBe('updated body')

    const patched = thread.comments.value[0]!
    expect(patched.body).toBe('updated body')
    expect(patched.updated_at).not.toBe(patched.created_at)
  })

  it('edit rejects an empty body without writing', async () => {
    const thread = useCommunityComments('post-1')
    const { error } = await thread.edit(commentRow('a') as CommunityComment, '   ')
    expect(error).toBe('empty')
    expect(state.writes).toEqual([])
  })

  it('edit refuses once the 1-hour window has passed', async () => {
    const stale = commentRow('a', {
      created_at: new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString()
    })
    const thread = useCommunityComments('post-1')
    const { error } = await thread.edit(stale as CommunityComment, 'too late')
    expect(error).toBe('expired')
    expect(state.writes).toEqual([])
  })

  it('edit surfaces a write failure and leaves the thread untouched', async () => {
    state.commentRows = [commentRow('a')]
    const thread = useCommunityComments('post-1')
    await thread.load()
    const comment = thread.comments.value[0]!

    state.writeError = { message: 'nope' }
    const { error } = await thread.edit(comment, 'new body')
    expect(error).toBe('failed')
    expect(thread.comments.value[0]!.body).toBe('comment a')
  })

  it('toggleLike records the like and moves the count straight away', async () => {
    state.commentRows = [commentRow('a')]
    const thread = useCommunityComments('post-1')
    await thread.load()
    expect(thread.comments.value[0]!.liked_by_viewer).toBe(false)

    const { error } = await thread.toggleLike(thread.comments.value[0]!)
    expect(error).toBeUndefined()
    expect(state.writes).toContainEqual({
      table: 'profile_post_comment_likes',
      op: 'insert',
      values: { comment_id: 'a', profile_id: 'viewer-1' }
    })
    expect(thread.comments.value[0]!.liked_by_viewer).toBe(true)
    expect(thread.comments.value[0]!.like_count).toBe(1)
  })

  it('toggleLike rolls the heart and the count back when the write fails', async () => {
    state.commentRows = [commentRow('a', { like_count: 4 })]
    const thread = useCommunityComments('post-1')
    await thread.load()

    state.writeError = { message: 'nope' }
    const { error } = await thread.toggleLike(thread.comments.value[0]!)
    expect(error).toBe('failed')
    expect(thread.comments.value[0]!.liked_by_viewer).toBe(false)
    expect(thread.comments.value[0]!.like_count).toBe(4)
  })

  it('shows a comment the viewer already liked as liked, and unlikes it', async () => {
    state.commentRows = [commentRow('a', { like_count: 2 })]
    state.viewerLikes = [{ comment_id: 'a' }]
    const thread = useCommunityComments('post-1')
    await thread.load()
    expect(thread.comments.value[0]!.liked_by_viewer).toBe(true)

    await thread.toggleLike(thread.comments.value[0]!)
    expect(state.writes).toContainEqual({ table: 'profile_post_comment_likes', op: 'delete' })
    expect(thread.comments.value[0]!.liked_by_viewer).toBe(false)
    expect(thread.comments.value[0]!.like_count).toBe(1)
  })
})
