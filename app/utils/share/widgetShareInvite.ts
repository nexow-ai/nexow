// A widget someone sent privately (0156 widget_direct_shares), seen as an
// INVITATION: what state it is in for this viewer, and what they may do about it.
//
// The same share shows on three surfaces — the notifications inbox, the message
// that carried its link, and the toast raised when it lands — so the rules live
// here, pure, and every surface asks the same question of the same row.
//
// What the contract can and cannot say:
//
//   pending      — the row is there and `accepted_widget_id` is null.
//   added        — `accepted_widget_id` is set (accept_widget_share ran).
//   declined     — the viewer deleted the row (the parties' delete policy) FROM
//                  THIS DEVICE. The row is gone, so nothing on the server records
//                  a refusal: it is remembered locally, per account.
//   unavailable  — no row for this viewer and no local memory of declining it:
//                  taken back by its sender, declined elsewhere, or never theirs.
//                  RLS cannot tell those apart, so neither do we. There is no
//                  expiry in the contract; this is what "expired" amounts to.
//
// Pure — no I/O, no Nuxt — so node tests import it.

import { widgetIconUrl } from '~/widgets/widgetIcon'

export interface WidgetInvitePerson {
  id: string
  username: string | null
  display_name: string | null
  avatar_url: string | null
}

/** A share without its code: what a card needs, and nothing heavier. */
export interface WidgetInvite {
  id: string
  senderId: string
  recipientId: string
  title: string
  createdAt: string
  acceptedAt: string | null
  /** The recipient's copy, once they added it. */
  acceptedWidgetId: string | null
  /** The widget's chosen icon at send time (0159), or null for the default. */
  iconUrl: string | null
  sender: WidgetInvitePerson | null
  recipient: WidgetInvitePerson | null
}

export interface WidgetInviteRow {
  id: string
  sender_id: string
  recipient_id: string
  title?: string | null
  created_at: string
  accepted_at?: string | null
  accepted_widget_id?: string | null
}

export function inviteFromRow(
  row: WidgetInviteRow,
  people: ReadonlyMap<string, WidgetInvitePerson>,
  icon: unknown
): WidgetInvite {
  return {
    id: row.id,
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    title: row.title?.trim() || '',
    createdAt: row.created_at,
    acceptedAt: row.accepted_at ?? null,
    acceptedWidgetId: row.accepted_widget_id ?? null,
    iconUrl: widgetIconUrl(icon),
    sender: people.get(row.sender_id) ?? null,
    recipient: people.get(row.recipient_id) ?? null
  }
}

/** How far a share's row has been read for this viewer. */
export type WidgetInviteLoad = 'loading' | 'ready' | 'gone' | 'error'

export type WidgetInviteStatus = 'loading' | 'pending' | 'added' | 'declined' | 'unavailable' | 'error'

export function inviteStatus(
  load: WidgetInviteLoad | undefined,
  invite: Pick<WidgetInvite, 'acceptedWidgetId'> | null | undefined,
  declined: boolean
): WidgetInviteStatus {
  if (declined) return 'declined'
  if (!load || load === 'loading') return invite ? statusOfRow(invite) : 'loading'
  if (load === 'gone') return 'unavailable'
  // A failed re-read keeps what was last known rather than blanking the card.
  if (load === 'error') return invite ? statusOfRow(invite) : 'error'
  return invite ? statusOfRow(invite) : 'unavailable'
}

function statusOfRow(invite: Pick<WidgetInvite, 'acceptedWidgetId'>): WidgetInviteStatus {
  return invite.acceptedWidgetId ? 'added' : 'pending'
}

export type WidgetInviteRole = 'recipient' | 'sender'

/** Which side of the share the viewer is on; null while unknown or neither. */
export function inviteRole(
  invite: Pick<WidgetInvite, 'senderId' | 'recipientId'> | null | undefined,
  viewerId: string | null | undefined
): WidgetInviteRole | null {
  if (!invite || !viewerId) return null
  if (invite.recipientId === viewerId) return 'recipient'
  if (invite.senderId === viewerId) return 'sender'
  return null
}

/**
 *   add      — accept_widget_share, then put the copy on the current screen.
 *   preview  — the share's page (/ws/<id>): run it and read its code first.
 *   decline  — delete the row (recipient).
 *   open     — the copy already added: show it on the canvas.
 *   view     — the sender's look at what they sent (/ws/<id>).
 */
export type WidgetInviteAction = 'add' | 'preview' | 'decline' | 'open' | 'view'

export function inviteActions(status: WidgetInviteStatus, role: WidgetInviteRole | null): WidgetInviteAction[] {
  if (role === 'recipient') {
    if (status === 'pending') return ['add', 'preview', 'decline']
    if (status === 'added') return ['open']
    return []
  }
  if (role === 'sender') return status === 'pending' || status === 'added' ? ['view'] : []
  return []
}

// ---- remembered ids (declined / seen), per account, on this device -------------

/** Enough to cover a busy inbox; the oldest fall off. */
export const INVITE_MEMORY_CAP = 200

export function parseInviteIds(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const value: unknown = JSON.parse(raw)
    if (!Array.isArray(value)) return []
    return [...new Set(value.filter((v): v is string => typeof v === 'string' && !!v))].slice(-INVITE_MEMORY_CAP)
  } catch {
    return []
  }
}

/** `ids` with `id` remembered (most recent last), capped. The same array when
 *  nothing changes, so a ref holding it does not fire. */
export function rememberInviteId(ids: readonly string[], id: string): string[] {
  if (!id || ids.includes(id)) return ids as string[]
  return [...ids, id].slice(-INVITE_MEMORY_CAP)
}

// ---- placing an accepted widget -------------------------------------------------

export type PlaceOutcome = 'focused' | 'placed' | 'missing' | 'blocked'

/**
 * Keep asking for a placement until it lands or the window closes. A copy filed
 * by accept_widget_share reaches this device by replication, so the first answers
 * are often 'missing' (no record yet) or 'blocked' (layout not provably current):
 * both are a retry, as in the `/?widget=<id>` deep link. Returns the last answer.
 */
export async function placeWithRetry(
  place: () => Promise<PlaceOutcome>,
  options: { timeoutMs?: number, intervalMs?: number, now?: () => number, wait?: (ms: number) => Promise<void> } = {}
): Promise<PlaceOutcome> {
  const timeoutMs = options.timeoutMs ?? 15_000
  const intervalMs = options.intervalMs ?? 600
  const now = options.now ?? Date.now
  const wait = options.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
  const deadline = now() + timeoutMs
  let outcome: PlaceOutcome = 'blocked'
  for (;;) {
    try {
      outcome = await place()
    } catch {
      // A failed read is a retry, not a verdict.
      outcome = 'blocked'
    }
    if (outcome === 'placed' || outcome === 'focused') return outcome
    if (now() >= deadline) return outcome
    await wait(intervalMs)
  }
}
