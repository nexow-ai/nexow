// Live sessions this account hosts or has been invited to — the state behind the
// invite modal, the screen-tab menu and (later) the Shared workspace.
//
// A module singleton, like useCommunityFriends: the tab strip, the canvas menu
// and the modal all have to agree about which screens are live, and three
// independent copies of that would disagree the moment one of them refreshed.
//
// Two write paths, and the split is deliberate:
//
//   POST /api/screens/collab/*   creating a session, seating a collaborator.
//                                These decide what a session COSTS, so the tier
//                                and seat rules are enforced server-side and the
//                                underlying RPCs are service-role only (0129).
//   supabase.rpc(...)            everything else — roles, removal, leaving,
//                                ending, settings. None of these can increase
//                                cost, so they go direct for latency.
//
// Errors arrive from Postgres as bare keys and are mapped 1:1 onto
// `collab.errors.*`. The three vocabularies (SQL / this map / the locale file)
// have to stay in step; a key that reaches the UI unmapped renders as nothing.

import { computed, ref } from 'vue'
import type { CollabRole } from '~/collab/presence'
import type { Database } from '~/types/database.types'
import { isCloudMode } from '~/sync/mode'

export interface CollabMember {
  id: string
  role: CollabRole
  username: string | null
  name: string
  avatarUrl: string | null
}

/** A session as the lists carry it. Owner-only fields are absent on a joined
 *  row and vice versa — the RPC decides what each side may see. */
export interface CollabSession {
  id: string
  status: 'live' | 'paused' | 'ended'
  title: string
  allowEdit: boolean
  /** Owned rows. */
  dashboardId?: string
  workspaceId?: string
  guestAiEnabled?: boolean
  aiBudget?: number
  aiSpent?: number
  memberCount?: number
  /** Joined rows. */
  ownerId?: string
  ownerName?: string
  ownerUsername?: string
  ownerAvatarUrl?: string
  role?: CollabRole
}

/** The full picture for one session, including its roster. */
export interface CollabSessionInfo extends CollabSession {
  canJoin: boolean
  canWrite: boolean
  aiRemaining: number
  layoutRev: number
  members: CollabMember[]
}

const ERROR_KEYS = [
  'notSignedIn',
  'notAFriend',
  'tooManyMembers',
  'tooManySessions',
  'notOwner',
  'notAMember',
  'sessionEnded',
  'sessionPaused',
  'readOnlyShare',
  'screenLocked',
  'alreadyLive',
  'ownerCannotLeave',
  'budgetSpent',
  'privacyMode',
  'tierRequired'
] as const

export type CollabErrorKey = (typeof ERROR_KEYS)[number] | 'generic'

/** Recognise a bare RPC key inside whatever Postgres wrapped it in. Anything
 *  unrecognised becomes `generic` rather than surfacing raw SQL to a user. */
export function collabErrorKey(message: string | null | undefined): CollabErrorKey {
  const raw = (message ?? '').trim()
  for (const key of ERROR_KEYS) if (raw.includes(key)) return key
  return 'generic'
}

const owned = ref<CollabSession[]>([])
const joined = ref<CollabSession[]>([])
const loading = ref(false)
/** Whose lists these are. Cleared on account switch so one account's sessions
 *  can never be shown to the next. */
const loadedFor = ref<string | null>(null)

function asSession(raw: Record<string, unknown>): CollabSession {
  return {
    id: String(raw.id ?? ''),
    status: (raw.status as CollabSession['status']) ?? 'ended',
    title: typeof raw.title === 'string' ? raw.title : '',
    allowEdit: raw.allowEdit !== false,
    ...(typeof raw.dashboardId === 'string' ? { dashboardId: raw.dashboardId } : {}),
    ...(typeof raw.workspaceId === 'string' ? { workspaceId: raw.workspaceId } : {}),
    ...(typeof raw.guestAiEnabled === 'boolean' ? { guestAiEnabled: raw.guestAiEnabled } : {}),
    ...(typeof raw.aiBudget === 'number' ? { aiBudget: raw.aiBudget } : {}),
    ...(typeof raw.aiSpent === 'number' ? { aiSpent: raw.aiSpent } : {}),
    ...(typeof raw.memberCount === 'number' ? { memberCount: raw.memberCount } : {}),
    ...(typeof raw.ownerId === 'string' ? { ownerId: raw.ownerId } : {}),
    ...(typeof raw.ownerName === 'string' ? { ownerName: raw.ownerName } : {}),
    ...(typeof raw.ownerUsername === 'string' ? { ownerUsername: raw.ownerUsername } : {}),
    ...(typeof raw.ownerAvatarUrl === 'string' ? { ownerAvatarUrl: raw.ownerAvatarUrl } : {}),
    ...(raw.role ? { role: raw.role as CollabRole } : {})
  }
}

function asMember(raw: Record<string, unknown>): CollabMember {
  const id = String(raw.id ?? '')
  const username = typeof raw.username === 'string' ? raw.username : null
  return {
    id,
    role: (raw.role as CollabRole) ?? 'viewer',
    username,
    name: (typeof raw.name === 'string' && raw.name) || username || 'Someone',
    avatarUrl: typeof raw.avatarUrl === 'string' ? raw.avatarUrl : null
  }
}

function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : []
}

export function useScreenCollab() {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()
  const access = useCollabAccess()

  /** Hosting is possible at all: signed in, cloud storage, and a plan that buys
   *  it. Privacy mode is a hard no — a local-only account must not leave its own
   *  widget code and chat sitting in cloud projection rows. */
  const available = computed(() => !!auth.userId.value && isCloudMode() && access.canHost.value)

  /** Live sessions only. An ended one lingers in the lists just long enough for
   *  the UI to say so. */
  const liveOwned = computed(() => owned.value.filter((s) => s.status !== 'ended'))

  function sessionForScreen(screenId: string): CollabSession | undefined {
    return liveOwned.value.find((s) => s.dashboardId === screenId)
  }

  function isLive(screenId: string): boolean {
    return !!sessionForScreen(screenId)
  }

  async function refresh(force = false): Promise<void> {
    const uid = auth.userId.value
    if (!uid || !isCloudMode()) {
      owned.value = []
      joined.value = []
      loadedFor.value = null
      return
    }
    if (!force && loadedFor.value === uid) return
    loading.value = true
    try {
      const { data, error } = await supabase.rpc('list_collab_sessions')
      if (error) return
      const payload = (data ?? {}) as Record<string, unknown>
      owned.value = rows(payload.owned).map(asSession)
      joined.value = rows(payload.joined).map(asSession)
      loadedFor.value = uid
    } catch (err) {
      // Never throw out of a refresh. It runs from a boot plugin's watcher and
      // from a modal open; an exception in either place would take down something
      // that has nothing to do with collaboration. Not knowing what is live is a
      // recoverable state — the next refresh tries again.
      console.warn('[nexow] collab sessions refresh failed', err)
    } finally {
      loading.value = false
    }
  }

  /** Everything about one session, roster included. `null` when the caller may
   *  not see it — which is an answer, not an error. */
  async function info(sessionId: string): Promise<CollabSessionInfo | null> {
    const { data, error } = await supabase.rpc('collab_session_info', { p_session: sessionId })
    if (error || !data) return null
    const raw = data as Record<string, unknown>
    if (!raw.id) return null
    return {
      ...asSession(raw),
      canJoin: raw.canJoin === true,
      canWrite: raw.canWrite === true,
      aiRemaining: typeof raw.aiRemaining === 'number' ? raw.aiRemaining : 0,
      layoutRev: typeof raw.layoutRev === 'number' ? raw.layoutRev : 0,
      members: rows(raw.members).map(asMember)
    }
  }

  /**
   * Go live on a screen with an initial guest list.
   *
   * Partial success is a real outcome, not an error: the session starts even if
   * one invite bounced (someone unfriended since the picker loaded), and the
   * caller gets the failures so it can say which.
   */
  async function startSession(input: {
    dashboardId: string
    workspaceId: string
    title?: string
    memberIds?: string[]
    allowEdit?: boolean
  }): Promise<{ id?: string; failed?: { id: string; error: CollabErrorKey }[]; error?: CollabErrorKey }> {
    // Refuse locally with the reason, rather than letting the route 401/402 —
    // the caller needs to know WHICH of the three it was to say anything useful.
    if (!auth.userId.value) return { error: 'notSignedIn' }
    if (!isCloudMode()) return { error: 'privacyMode' }
    if (!access.canHost.value) return { error: 'tierRequired' }
    try {
      const res = await $fetch<{ id: string; invited: string[]; failed: { id: string; error: string }[] }>(
        '/api/screens/collab',
        { method: 'POST', body: input }
      )
      await refresh(true)
      return {
        id: res.id,
        failed: (res.failed ?? []).map((f) => ({ id: f.id, error: collabErrorKey(f.error) }))
      }
    } catch (err) {
      return { error: fetchErrorKey(err) }
    }
  }

  async function addMember(sessionId: string, profileId: string): Promise<{ error?: CollabErrorKey }> {
    try {
      await $fetch<unknown>('/api/screens/collab/members', {
        method: 'POST',
        body: { sessionId, profileId }
      })
      await refresh(true)
      return {}
    } catch (err) {
      return { error: fetchErrorKey(err) }
    }
  }

  async function setRole(sessionId: string, profileId: string, role: 'editor' | 'viewer') {
    const { error } = await supabase.rpc('set_collab_role', {
      p_session: sessionId,
      p_profile: profileId,
      p_role: role
    })
    return error ? { error: collabErrorKey(error.message) } : {}
  }

  async function removeMember(sessionId: string, profileId: string) {
    const { error } = await supabase.rpc('remove_collab_member', {
      p_session: sessionId,
      p_profile: profileId
    })
    if (error) return { error: collabErrorKey(error.message) }
    await refresh(true)
    return {}
  }

  async function setSettings(
    sessionId: string,
    patch: { allowEdit?: boolean; guestAi?: boolean; aiBudget?: number }
  ) {
    const { error } = await supabase.rpc('set_collab_settings', {
      p_session: sessionId,
      p_allow_edit: patch.allowEdit ?? null,
      p_guest_ai: patch.guestAi ?? null,
      p_ai_budget: patch.aiBudget ?? null
    })
    if (error) return { error: collabErrorKey(error.message) }
    // Optimistic, so the toggle doesn't wait a round trip to look like it worked.
    const row = owned.value.find((s) => s.id === sessionId)
    if (row) {
      if (patch.allowEdit !== undefined) row.allowEdit = patch.allowEdit
      if (patch.guestAi !== undefined) row.guestAiEnabled = patch.guestAi
      if (patch.aiBudget !== undefined) row.aiBudget = patch.aiBudget
    }
    return {}
  }

  async function endSession(sessionId: string) {
    const { error } = await supabase.rpc('end_collab_session', { p_session: sessionId })
    if (error) return { error: collabErrorKey(error.message) }
    owned.value = owned.value.filter((s) => s.id !== sessionId)
    return {}
  }

  async function leaveSession(sessionId: string) {
    const { error } = await supabase.rpc('leave_collab_session', { p_session: sessionId })
    if (error) return { error: collabErrorKey(error.message) }
    joined.value = joined.value.filter((s) => s.id !== sessionId)
    return {}
  }

  /** Drop everything on sign-out / account switch. One account's live sessions
   *  must never be visible to the next one in the same tab. */
  function reset(): void {
    owned.value = []
    joined.value = []
    loadedFor.value = null
  }

  return {
    owned: computed(() => owned.value),
    liveOwned,
    joined: computed(() => joined.value),
    loading: computed(() => loading.value),
    available,
    sessionForScreen,
    isLive,
    refresh,
    info,
    startSession,
    addMember,
    setRole,
    removeMember,
    setSettings,
    endSession,
    leaveSession,
    reset
  }
}

/** Pull the mapped key out of a failed $fetch. The routes put it in
 *  `data.error`; a network failure has no body at all. */
function fetchErrorKey(err: unknown): CollabErrorKey {
  const body = (err as { data?: { data?: { error?: string }; statusMessage?: string } })?.data
  return collabErrorKey(body?.data?.error ?? body?.statusMessage ?? (err as Error)?.message)
}
