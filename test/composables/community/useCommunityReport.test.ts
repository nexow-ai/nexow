// @vitest-environment node
//
// useCommunityReport: the client half of the community_reports triage queue.
//
// Two things make a report row trustworthy and both live here: the target must
// land in exactly ONE of the three nullable id columns (the table's check
// constraint depends on it, and a report filed against the wrong column points
// moderators at nothing), and the unique (reporter, target) index must surface
// as 'duplicate' rather than a generic failure — the UI says "you already
// reported this" off that distinction.

import { describe, it, expect, beforeEach, vi } from 'vitest'
import { ref, type Ref } from 'vue'
import type { ReportTarget } from '~/composables/community/useCommunityReport'

const state = {
  inserts: [] as Array<{ table: string, row: Record<string, unknown> }>,
  error: null as { code?: string, message: string } | null
}

const client = {
  from: vi.fn((table: string) => ({
    insert: (row: Record<string, unknown>) => {
      state.inserts.push({ table, row })
      return Promise.resolve({ error: state.error })
    }
  }))
}

vi.mock(
  '../../../node_modules/@nuxtjs/supabase/dist/runtime/composables/useSupabaseClient',
  () => ({ useSupabaseClient: () => client })
)

const userId: Ref<string | null> = ref('viewer-1')
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId })
}))

async function report() {
  const { useCommunityReport } = await import('~/composables/community/useCommunityReport')
  return useCommunityReport()
}

describe('useCommunityReport', () => {
  beforeEach(() => {
    state.inserts = []
    state.error = null
    userId.value = 'viewer-1'
    vi.clearAllMocks()
  })

  it('refuses to file a report while signed out, and writes nothing', async () => {
    userId.value = null
    const { submitReport } = await report()

    expect(await submitReport({ kind: 'post', postId: 'p1' }, 'spam')).toEqual({ error: 'notSignedIn' })
    expect(state.inserts).toHaveLength(0)
  })

  it.each<[ReportTarget, 'post_id' | 'comment_id' | 'profile_id', string]>([
    [{ kind: 'post', postId: 'p1' }, 'post_id', 'p1'],
    [{ kind: 'comment', commentId: 'c1' }, 'comment_id', 'c1'],
    [{ kind: 'profile', profileId: 'u1' }, 'profile_id', 'u1']
  ])('files a %s report into exactly one id column', async (target, column, value) => {
    const { submitReport } = await report()

    const result = await submitReport(target, 'harassment')

    expect(result).toEqual({})
    expect(state.inserts).toHaveLength(1)
    const { table, row } = state.inserts[0]!
    expect(table).toBe('community_reports')
    expect(row.reporter_id).toBe('viewer-1')
    expect(row.target_kind).toBe(target.kind)
    expect(row.reason).toBe('harassment')
    expect(row[column]).toBe(value)
    // The other two must be explicitly NULL, not left undefined.
    for (const other of ['post_id', 'comment_id', 'profile_id'] as const) {
      if (other !== column) expect(row[other]).toBeNull()
    }
  })

  it('trims the free-text detail and stores NULL when it is blank or absent', async () => {
    const { submitReport } = await report()

    await submitReport({ kind: 'post', postId: 'p1' }, 'spam', '  bot account  ')
    expect(state.inserts[0]!.row.detail).toBe('bot account')

    await submitReport({ kind: 'post', postId: 'p2' }, 'spam', '   ')
    expect(state.inserts[1]!.row.detail).toBeNull()

    await submitReport({ kind: 'post', postId: 'p3' }, 'spam')
    expect(state.inserts[2]!.row.detail).toBeNull()
  })

  it('maps the unique-index violation to duplicate so the UI can say "already reported"', async () => {
    const { submitReport } = await report()
    state.error = { code: '23505', message: 'duplicate key value violates unique constraint' }

    expect(await submitReport({ kind: 'post', postId: 'p1' }, 'spam')).toEqual({ error: 'duplicate' })
  })

  it('maps any other rejection to failed', async () => {
    const { submitReport } = await report()
    state.error = { code: '42501', message: 'permission denied' }

    expect(await submitReport({ kind: 'profile', profileId: 'u1' }, 'other')).toEqual({ error: 'failed' })
  })
})
