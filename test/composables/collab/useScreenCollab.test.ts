// The owner-side session store.
//
// The two things worth pinning are the ones a user would experience as
// nonsense rather than as an error:
//
//   * ERROR MAPPING. Postgres raises bare keys; the locale file spells them out.
//     A key that falls through unmapped renders as an empty toast, so `generic`
//     has to be the floor and the recognised set has to match the SQL.
//   * ACCOUNT SCOPING. The refs are module-level (three surfaces have to agree
//     about which screens are live), which means a stale list is a cross-account
//     leak, not just a stale list.

import { describe, it, expect, afterAll, beforeEach, vi } from 'vitest'
import { ref } from 'vue'
import { mockNuxtImport } from '@nuxt/test-utils/runtime'
import { setPremiumTier } from '~/billing/entitlements'
import { setStorageMode } from '~/sync/mode'
import { collabErrorKey, useScreenCollab } from '~/composables/collab/useScreenCollab'

const rpc = vi.fn()
const authState = { userId: ref<string | null>('owner-1') }

// `from` is a no-op chain: background plugins booted by the nuxt env (agent
// deployments, bot runs) reach for the same client and would otherwise throw an
// unhandled rejection that reads like a failure of this file.
const emptyQuery = {
  select: () => emptyQuery,
  eq: () => emptyQuery,
  neq: () => emptyQuery,
  in: () => emptyQuery,
  order: () => emptyQuery,
  limit: () => emptyQuery,
  maybeSingle: () => Promise.resolve({ data: null, error: null }),
  then: (resolve: (v: unknown) => unknown) => resolve({ data: [], error: null })
}

mockNuxtImport('useSupabaseClient', () => () => ({
  rpc,
  from: () => emptyQuery,
  channel: () => {
    const ch = {
      on: () => ch,
      subscribe: () => ch
    }
    return ch
  },
  removeChannel: () => {}
}))
mockNuxtImport('useAuth', () => () => authState)
mockNuxtImport('useAccount', () => () => ({ openAccountTab: vi.fn() }))

const SESSION = {
  id: 'sess-1',
  status: 'live',
  title: 'Oanda',
  dashboardId: 'screen-a',
  workspaceId: 'ws-1',
  allowEdit: true,
  guestAiEnabled: true,
  aiBudget: 5000,
  aiSpent: 120,
  memberCount: 2
}

describe('collabErrorKey', () => {
  it('recognises a bare key inside whatever Postgres wrapped it in', () => {
    expect(collabErrorKey('notAFriend')).toBe('notAFriend')
    expect(collabErrorKey('ERROR: tooManyMembers (SQLSTATE 22023)')).toBe('tooManyMembers')
    expect(collabErrorKey('new row violates ... readOnlyShare')).toBe('readOnlyShare')
  })

  it('floors anything unrecognised at `generic`, never raw SQL', () => {
    // A user must never be shown "duplicate key value violates unique
    // constraint screen_collab_sessions_pkey".
    expect(collabErrorKey('duplicate key value violates unique constraint')).toBe('generic')
    expect(collabErrorKey('')).toBe('generic')
    expect(collabErrorKey(null)).toBe('generic')
    expect(collabErrorKey(undefined)).toBe('generic')
  })
})

describe('useScreenCollab', () => {
  beforeEach(() => {
    rpc.mockReset()
    authState.userId.value = 'owner-1'
    setPremiumTier('supporter')
    // Live collaboration only exists in cloud mode. The pre-auth test default is
    // 'local' (so the IndexedDB stores work), so this is the switch every collab
    // path checks first.
    setStorageMode('cloud')
    useScreenCollab().reset()
  })

  afterAll(() => setStorageMode('local'))

  it('loads the two lists and finds a session by its screen', async () => {
    rpc.mockResolvedValue({ data: { owned: [SESSION], joined: [] }, error: null })
    const collab = useScreenCollab()
    await collab.refresh(true)

    expect(rpc).toHaveBeenCalledWith('list_collab_sessions')
    expect(collab.isLive('screen-a')).toBe(true)
    expect(collab.isLive('screen-b')).toBe(false)
    expect(collab.sessionForScreen('screen-a')?.title).toBe('Oanda')
  })

  it('does not re-fetch for the same account unless forced', async () => {
    rpc.mockResolvedValue({ data: { owned: [], joined: [] }, error: null })
    const collab = useScreenCollab()
    await collab.refresh()
    await collab.refresh()
    expect(rpc).toHaveBeenCalledTimes(1)
    await collab.refresh(true)
    expect(rpc).toHaveBeenCalledTimes(2)
  })

  it('drops one account\'s sessions when the next one signs in', async () => {
    rpc.mockResolvedValue({ data: { owned: [SESSION], joined: [] }, error: null })
    const collab = useScreenCollab()
    await collab.refresh()
    expect(collab.isLive('screen-a')).toBe(true)

    // Signing out must not leave the previous account's live screens visible —
    // these are module-level refs shared by the tab strip and the canvas.
    authState.userId.value = null
    await collab.refresh()
    expect(collab.owned.value).toEqual([])
    expect(collab.isLive('screen-a')).toBe(false)
  })

  it('treats an ended session as not live, even while it lingers in the list', async () => {
    rpc.mockResolvedValue({
      data: { owned: [{ ...SESSION, status: 'ended' }], joined: [] },
      error: null
    })
    const collab = useScreenCollab()
    await collab.refresh(true)
    // It stays in `owned` long enough for the UI to say so, but nothing treats
    // the screen as shared.
    expect(collab.isLive('screen-a')).toBe(false)
  })

  it('refuses to start a session and says WHICH of the three reasons it was', async () => {
    const collab = useScreenCollab()
    const input = { dashboardId: 'screen-a', workspaceId: 'ws-1' }

    setPremiumTier('free')
    expect((await collab.startSession(input)).error).toBe('tierRequired')

    // Privacy mode is a hard no whatever the plan says: a local-only account
    // must not leave its widget code sitting in cloud projection rows.
    setPremiumTier('sponsor')
    setStorageMode('local')
    expect((await collab.startSession(input)).error).toBe('privacyMode')
    setStorageMode('cloud')

    // Signed out beats both: the caller needs the reason it can act on.
    authState.userId.value = null
    expect((await collab.startSession(input)).error).toBe('notSignedIn')
  })

  it('maps a failed role change onto an i18n key rather than throwing', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'notOwner' } })
    const collab = useScreenCollab()
    expect(await collab.setRole('sess-1', 'p-2', 'viewer')).toEqual({ error: 'notOwner' })
  })

  it('reads the roster through collab_session_info and normalises it', async () => {
    rpc.mockResolvedValue({
      data: {
        ...SESSION,
        canJoin: true,
        canWrite: true,
        aiRemaining: 4880,
        layoutRev: 7,
        members: [
          { id: 'owner-1', role: 'owner', username: 'ada', name: 'Ada', avatarUrl: null },
          // A member row with no display name must still be nameable.
          { id: 'p-2', role: 'editor', username: 'bea', avatarUrl: null }
        ]
      },
      error: null
    })
    const info = await useScreenCollab().info('sess-1')
    expect(info?.layoutRev).toBe(7)
    expect(info?.aiRemaining).toBe(4880)
    expect(info?.members.map((m) => m.name)).toEqual(['Ada', 'bea'])
    expect(info?.members[1]!.role).toBe('editor')
  })

  it('returns null for a session the caller may not see', async () => {
    // "You're not invited" is an answer, not an error — the RPC never raises.
    rpc.mockResolvedValue({ data: { canJoin: false }, error: null })
    expect(await useScreenCollab().info('sess-x')).toBeNull()
  })
})
