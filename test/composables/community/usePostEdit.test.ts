// @vitest-environment node
//
// usePostEdit: the one-hour owner edit window on a published post.
//
// The window is the whole point of the composable — the DB is happy to accept a
// late UPDATE, so if this client-side gate ever stops firing, posts become
// silently rewritable forever. These cases pin the gate (checked BEFORE any
// write leaves the device), the exact row/payload that goes over the wire, and
// the "cleared body stores NULL, not an empty string" normalisation the feed
// renderers depend on to tell "no text" from "text that is blank".

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { POST_EDIT_WINDOW_MS } from '~/utils/postEditWindow'

interface UpdateCall {
  table: string
  payload: Record<string, unknown>
  filters: Record<string, unknown>
}

const state = {
  updates: [] as UpdateCall[],
  error: null as { message: string } | null
}

const client = {
  from: vi.fn((table: string) => ({
    update: (payload: Record<string, unknown>) => {
      const call: UpdateCall = { table, payload, filters: {} }
      state.updates.push(call)
      const chain: Record<string, unknown> = {
        eq: (column: string, value: unknown) => {
          call.filters[column] = value
          return chain
        },
        then: (...args: Parameters<Promise<unknown>['then']>) =>
          Promise.resolve({ error: state.error }).then(...args)
      }
      return chain
    }
  }))
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId: ref('viewer-1') })
}))

const NOW = Date.parse('2026-07-31T12:00:00.000Z')

/** An ISO timestamp `ms` milliseconds before the frozen clock. */
function agoIso(ms: number): string {
  return new Date(NOW - ms).toISOString()
}

describe('usePostEdit', () => {
  beforeEach(() => {
    state.updates = []
    state.error = null
    vi.clearAllMocks()
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
  })

  it('refuses an edit past the window without sending anything to the server', async () => {
    const { usePostEdit } = await import('~/composables/community/usePostEdit')
    const { updatePostBody } = usePostEdit()

    const result = await updatePostBody({
      id: 'post-1',
      createdAt: agoIso(POST_EDIT_WINDOW_MS + 1),
      body: 'sneaky rewrite'
    })

    expect(result).toEqual({ error: 'expired' })
    // The gate has to run BEFORE the write — an expired edit that still hits the
    // table would be accepted by a permissive policy.
    expect(state.updates).toHaveLength(0)
  })

  it('updates the addressed row with the trimmed body and a fresh updated_at', async () => {
    const { usePostEdit } = await import('~/composables/community/usePostEdit')

    const result = await usePostEdit().updatePostBody({
      id: 'post-1',
      createdAt: agoIso(60_000),
      body: '  edited body  '
    })

    expect(result).toEqual({})
    expect(state.updates).toHaveLength(1)
    const call = state.updates[0]!
    expect(call.table).toBe('profile_posts')
    expect(call.payload.body).toBe('edited body')
    expect(call.payload.updated_at).toBe(new Date(NOW).toISOString())
    expect(call.filters).toEqual({ id: 'post-1' })
  })

  it('stores NULL when the body is cleared, so "no text" stays distinguishable', async () => {
    const { usePostEdit } = await import('~/composables/community/usePostEdit')

    await usePostEdit().updatePostBody({
      id: 'post-2',
      createdAt: agoIso(1000),
      body: '   \n  '
    })

    expect(state.updates[0]!.payload.body).toBeNull()
  })

  it('still allows an edit right up to the last millisecond of the window', async () => {
    const { usePostEdit } = await import('~/composables/community/usePostEdit')

    const result = await usePostEdit().updatePostBody({
      id: 'post-3',
      createdAt: agoIso(POST_EDIT_WINDOW_MS - 1),
      body: 'just in time'
    })

    expect(result).toEqual({})
    expect(state.updates).toHaveLength(1)
  })

  it('reports a rejected write as failed rather than pretending it saved', async () => {
    const { usePostEdit } = await import('~/composables/community/usePostEdit')
    state.error = { message: 'row level security' }

    const result = await usePostEdit().updatePostBody({
      id: 'post-4',
      createdAt: agoIso(1000),
      body: 'nope'
    })

    expect(result).toEqual({ error: 'failed' })
  })

  it('treats an unparseable created_at as expired', async () => {
    const { usePostEdit } = await import('~/composables/community/usePostEdit')

    const result = await usePostEdit().updatePostBody({
      id: 'post-5',
      createdAt: 'not-a-date',
      body: 'hello'
    })

    expect(result).toEqual({ error: 'expired' })
    expect(state.updates).toHaveLength(0)
  })
})
