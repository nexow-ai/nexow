// Invite links to private rooms (0210_chat_room_access.sql). A moderator makes one — it
// expires, may cap its uses, can be revoked — and the token comes back ONCE (only its hash is
// stored), so the panel shows the link right after creating it and never again. Anyone
// holding a link sees what it opens (chat_room_invite_preview, which works signed out) and
// joins through redeem_chat_room_invite.

import { ref } from 'vue'
import type { Database } from '~/types/database.types'

export interface RoomInvite {
  id: string
  label: string | null
  createdAt: string
  expiresAt: string
  maxUses: number | null
  uses: number
  revokedAt: string | null
}

export type InviteStatus = 'ok' | 'member' | 'full' | 'banned' | 'expired' | 'revoked' | 'used_up' | 'invalid'

export interface InvitePreview {
  status: InviteStatus
  roomId: string | null
  title: string | null
  description: string | null
  coverUrl: string | null
  coverKind: 'image' | 'video' | null
  memberCount: number | null
  inviterName: string | null
  inviterAvatar: string | null
}

/** Invite lengths the panel offers, in hours. */
export const INVITE_EXPIRY_HOURS = [24, 168, 720] as const
/** Use caps the panel offers (null = unlimited). */
export const INVITE_MAX_USES: (number | null)[] = [null, 1, 10, 50]

/** A redeem refusal as the i18n code the landing card shows. Pure. */
export function redeemError(message: string): string {
  if (message.includes('invite_expired')) return 'expired'
  if (message.includes('invite_revoked')) return 'revoked'
  if (message.includes('invite_used_up')) return 'used_up'
  if (message.includes('invite_invalid')) return 'invalid'
  if (message.includes('banned')) return 'banned'
  if (message.includes('too_many_members')) return 'full'
  if (message.includes('rate_limited')) return 'rateLimited'
  if (message.includes('not_signed_in')) return 'notSignedIn'
  return 'failed'
}

/** Is an invite still usable? Pure. */
export function inviteActive(invite: Pick<RoomInvite, 'revokedAt' | 'expiresAt' | 'maxUses' | 'uses'>, now = Date.now()): boolean {
  return !invite.revokedAt && Date.parse(invite.expiresAt) > now && (invite.maxUses === null || invite.uses < invite.maxUses)
}

export function useChatRoomInvites(roomId: string | null = null) {
  const supabase = useSupabaseClient<Database>()
  const invites = ref<RoomInvite[]>([])
  const loading = ref(false)

  async function load(): Promise<void> {
    if (!roomId) return
    loading.value = true
    try {
      const { data, error } = await supabase
        .from('chat_room_invites')
        .select('id, label, created_at, expires_at, max_uses, uses, revoked_at')
        .eq('room_id', roomId)
        .order('created_at', { ascending: false })
        .limit(50)
      if (error) return
      invites.value = (data ?? []).map((r) => ({
        id: r.id, label: r.label, createdAt: r.created_at, expiresAt: r.expires_at,
        maxUses: r.max_uses, uses: r.uses, revokedAt: r.revoked_at
      }))
    } finally {
      loading.value = false
    }
  }

  /** Make a link; the token is in the result and nowhere else, ever. */
  async function create(expiresHours: number, maxUses: number | null, label?: string): Promise<{ token?: string, error?: string }> {
    if (!roomId) return { error: 'failed' }
    const { data, error } = await supabase.rpc('create_chat_room_invite', {
      p_room: roomId, p_expires_hours: expiresHours, p_max_uses: maxUses, p_label: label ?? null
    })
    if (error) {
      const message = error.message ?? ''
      if (message.includes('too_many_invites')) return { error: 'tooManyInvites' }
      if (message.includes('rate_limited')) return { error: 'rateLimited' }
      if (message.includes('not_allowed')) return { error: 'notAllowed' }
      return { error: 'failed' }
    }
    const row = Array.isArray(data) ? data[0] : null
    if (!row?.token) return { error: 'failed' }
    await load()
    return { token: row.token }
  }

  async function revoke(inviteId: string): Promise<{ error?: string }> {
    const { error } = await supabase.rpc('revoke_chat_room_invite', { p_invite: inviteId })
    if (error) return { error: 'failed' }
    await load()
    return {}
  }

  async function preview(token: string): Promise<InvitePreview> {
    const { data, error } = await supabase.rpc('chat_room_invite_preview', { p_token: token })
    const row = !error && Array.isArray(data) ? data[0] : null
    return {
      status: (row?.status as InviteStatus | undefined) ?? 'invalid',
      roomId: row?.room_id ?? null,
      title: row?.title ?? null,
      description: row?.description ?? null,
      coverUrl: row?.cover_url ?? null,
      coverKind: (row?.cover_kind as 'image' | 'video' | null | undefined) ?? null,
      memberCount: row?.member_count ?? null,
      inviterName: row?.inviter_name ?? null,
      inviterAvatar: row?.inviter_avatar ?? null
    }
  }

  async function redeem(token: string): Promise<{ roomId?: string, error?: string }> {
    const { data, error } = await supabase.rpc('redeem_chat_room_invite', { p_token: token })
    if (error || typeof data !== 'string') return { error: redeemError(error?.message ?? '') }
    return { roomId: data }
  }

  return { invites, loading, load, create, revoke, preview, redeem }
}
