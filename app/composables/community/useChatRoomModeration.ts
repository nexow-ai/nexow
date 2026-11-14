// Moderating one community room (0208_chat_room_moderation.sql): pins, roles, mutes, bans,
// kicks, slow mode, reports and the mod log. Per-instance (argument roomId), like
// useChatRoomMembers.
//
// Every action is an RPC that re-checks the caller server-side (the outranking rule: owner >
// moderator > member, official accounts as staff in Main). The client only decides what to
// OFFER. Before 0208 reaches the database the RPCs don't exist (PostgREST answers PGRST202):
// every action then reports `unavailable` and `available` turns false, so the UI hides itself.

import { computed, ref } from 'vue'
import type { Database } from '~/types/database.types'
import type { CommentAuthor } from '~/types/profileFeed'

export type ModerationError =
  | 'unavailable'
  | 'notSignedIn'
  | 'notAllowed'
  | 'notOwner'
  | 'notAMember'
  | 'pinLimit'
  | 'tooManyModerators'
  | 'invalidDuration'
  | 'mainRoom'
  | 'duplicate'
  | 'notFound'
  | 'liveOpen'
  | 'failed'

export type RoomReportReason = 'spam' | 'harassment' | 'illegal' | 'sexual' | 'other'
export const ROOM_REPORT_REASONS: RoomReportReason[] = ['spam', 'harassment', 'illegal', 'sexual', 'other']

/** The slow-mode windows set_chat_room_slow_mode accepts, in seconds (0 = off). */
export const SLOW_MODE_STEPS = [0, 5, 10, 30, 60, 300, 900, 3600] as const

/** Mute lengths the UI offers, in minutes (null = until lifted). */
export const MUTE_STEPS: (number | null)[] = [15, 60, 1440, null]

export interface RoomRestriction {
  profileId: string
  kind: 'mute' | 'ban'
  reason: string | null
  expiresAt: string | null
  createdAt: string
  profile: CommentAuthor | null
}

export interface RoomModLogEntry {
  id: string
  action: string
  actorId: string | null
  targetProfileId: string | null
  targetMessageId: string | null
  detail: Record<string, unknown>
  createdAt: string
  actor: CommentAuthor | null
  target: CommentAuthor | null
}

export interface RoomOpenReport {
  messageId: string | null
  count: number
  reasons: RoomReportReason[]
  lastReportedAt: string
}

const TOKENS: [string, ModerationError][] = [
  ['not_signed_in', 'notSignedIn'],
  ['not_allowed', 'notAllowed'],
  ['not_owner', 'notOwner'],
  ['not_a_member', 'notAMember'],
  ['pin_limit', 'pinLimit'],
  ['too_many_moderators', 'tooManyModerators'],
  ['invalid_duration', 'invalidDuration'],
  ['main_room', 'mainRoom'],
  ['duplicate', 'duplicate'],
  ['not_found', 'notFound'],
  ['live_open', 'liveOpen']
]

/** An RPC error as the i18n code the moderation UI shows. Pure. */
export function moderationError(err: { message?: string, code?: string } | null | undefined): ModerationError {
  if (!err) return 'failed'
  if (err.code === 'PGRST202' || err.code === '42883') return 'unavailable'
  const message = err.message ?? ''
  for (const [token, code] of TOKENS) if (message.includes(token)) return code
  return 'failed'
}

/** Is a restriction still in force? Pure. */
export function restrictionActive(r: Pick<RoomRestriction, 'expiresAt'>, now = Date.now()): boolean {
  return !r.expiresAt || Date.parse(r.expiresAt) > now
}

function toAuthor(row: { username: string | null, display_name: string | null, avatar_url: string | null } | undefined): CommentAuthor | null {
  return row ? { username: row.username, display_name: row.display_name, avatar_url: row.avatar_url } : null
}

export function useChatRoomModeration(roomId: string) {
  const supabase = useSupabaseClient<Database>()
  const auth = useAuth()

  /** False once an RPC turned out not to exist (0208 not applied yet). */
  const available = ref(true)
  /** The viewer's own mute in this room, if any. */
  const myMute = ref<RoomRestriction | null>(null)
  /** Official account: staff in Main. */
  const isStaff = ref(false)
  const restrictions = ref<RoomRestriction[]>([])
  const log = ref<RoomModLogEntry[]>([])
  const reports = ref<RoomOpenReport[]>([])
  const busy = ref(false)

  const muted = computed(() => !!myMute.value && restrictionActive(myMute.value))
  const bans = computed(() => restrictions.value.filter((r) => r.kind === 'ban' && restrictionActive(r)))
  const mutes = computed(() => restrictions.value.filter((r) => r.kind === 'mute' && restrictionActive(r)))

  async function profilesById(ids: (string | null)[]): Promise<Map<string, CommentAuthor>> {
    const unique = [...new Set(ids.filter((id): id is string => !!id))]
    const out = new Map<string, CommentAuthor>()
    if (!unique.length) return out
    const { data } = await supabase.from('profiles').select('id, username, display_name, avatar_url').in('id', unique)
    for (const p of data ?? []) {
      const author = toAuthor(p)
      if (author) out.set(p.id, author)
    }
    return out
  }

  /** The viewer's own standing: muted here? official (Main staff)? */
  async function loadOwn(): Promise<void> {
    const uid = auth.userId.value
    if (!uid) return
    const [{ data: own, error: ownErr }, { data: me }] = await Promise.all([
      supabase.from('chat_room_restrictions').select('*').eq('room_id', roomId).eq('profile_id', uid).eq('kind', 'mute').maybeSingle(),
      supabase.from('profiles').select('is_official').eq('id', uid).maybeSingle()
    ])
    if (ownErr && (ownErr.code === '42P01' || ownErr.code === 'PGRST205')) available.value = false
    myMute.value = own
      ? { profileId: own.profile_id, kind: 'mute', reason: own.reason, expiresAt: own.expires_at, createdAt: own.created_at, profile: null }
      : null
    isStaff.value = !!(me as { is_official?: boolean } | null)?.is_official
  }

  /** Every mute and ban in the room (moderators read them all; RLS shows others only their own). */
  async function loadRestrictions(): Promise<void> {
    const { data, error } = await supabase
      .from('chat_room_restrictions')
      .select('*')
      .eq('room_id', roomId)
      .order('created_at', { ascending: false })
      .limit(200)
    if (error) return
    const people = await profilesById((data ?? []).map((r) => r.profile_id))
    restrictions.value = (data ?? []).map((r) => ({
      profileId: r.profile_id,
      kind: r.kind as 'mute' | 'ban',
      reason: r.reason,
      expiresAt: r.expires_at,
      createdAt: r.created_at,
      profile: people.get(r.profile_id) ?? null
    }))
  }

  async function loadLog(): Promise<void> {
    const { data, error } = await supabase
      .from('chat_room_mod_log')
      .select('*')
      .eq('room_id', roomId)
      .order('created_at', { ascending: false })
      .limit(50)
    if (error) return
    const people = await profilesById((data ?? []).flatMap((r) => [r.actor_id, r.target_profile_id]))
    log.value = (data ?? []).map((r) => ({
      id: r.id,
      action: r.action,
      actorId: r.actor_id,
      targetProfileId: r.target_profile_id,
      targetMessageId: r.target_message_id,
      detail: (r.detail && typeof r.detail === 'object' ? r.detail : {}) as Record<string, unknown>,
      createdAt: r.created_at,
      actor: r.actor_id ? people.get(r.actor_id) ?? null : null,
      target: r.target_profile_id ? people.get(r.target_profile_id) ?? null : null
    }))
  }

  async function loadReports(): Promise<void> {
    const { data, error } = await supabase.rpc('chat_room_open_reports', { p_room: roomId })
    if (error) {
      if (moderationError(error) === 'unavailable') available.value = false
      return
    }
    reports.value = (data ?? []).map((r) => ({
      messageId: r.message_id,
      count: r.report_count,
      reasons: (r.reasons ?? []) as RoomReportReason[],
      lastReportedAt: r.last_reported_at
    }))
  }

  /** Run one moderation RPC; an i18n error code on failure. */
  async function call(fn: string, args: Record<string, unknown>): Promise<{ error?: ModerationError }> {
    busy.value = true
    try {
      const { error } = await (supabase.rpc as unknown as (f: string, a: Record<string, unknown>) => Promise<{ error: { message?: string, code?: string } | null }>)(fn, args)
      if (!error) return {}
      const code = moderationError(error)
      if (code === 'unavailable') available.value = false
      return { error: code }
    } finally {
      busy.value = false
    }
  }

  return {
    available,
    myMute,
    muted,
    isStaff,
    restrictions,
    bans,
    mutes,
    log,
    reports,
    busy,
    loadOwn,
    loadRestrictions,
    loadLog,
    loadReports,
    pin: (messageId: string, pinned: boolean) => call('set_chat_message_pinned', { p_message: messageId, p_pinned: pinned }),
    setRole: (profileId: string, role: 'moderator' | 'member') => call('set_chat_room_member_role', { p_room: roomId, p_profile: profileId, p_role: role }),
    transfer: (profileId: string) => call('transfer_chat_room_ownership', { p_room: roomId, p_profile: profileId }),
    mute: (profileId: string, minutes: number | null, reason?: string) =>
      call('mute_chat_room_member', { p_room: roomId, p_profile: profileId, p_minutes: minutes, p_reason: reason ?? null }),
    unmute: (profileId: string) => call('unmute_chat_room_member', { p_room: roomId, p_profile: profileId }),
    ban: (profileId: string, reason?: string, days?: number | null) =>
      call('ban_chat_room_member', { p_room: roomId, p_profile: profileId, p_reason: reason ?? null, p_days: days ?? null }),
    unban: (profileId: string) => call('unban_chat_room_member', { p_room: roomId, p_profile: profileId }),
    kick: (profileId: string) => call('kick_chat_room_member', { p_room: roomId, p_profile: profileId }),
    setSlowMode: (seconds: number) => call('set_chat_room_slow_mode', { p_room: roomId, p_seconds: seconds }),
    report: (messageId: string | null, reason: RoomReportReason, detail?: string) =>
      call('report_chat_room_content', { p_room: roomId, p_message: messageId, p_reason: reason, p_detail: detail ?? null }),
    dismissReports: (messageId: string | null) => call('dismiss_chat_room_reports', { p_room: roomId, p_message: messageId })
  }
}
