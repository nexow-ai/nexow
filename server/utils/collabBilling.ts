// Who pays when a collaborator prompts on someone else's live screen.
//
// The product promise is that an invited contact needs nothing — no plan, no
// credits — so their prompts bill the OWNER. That is only safe with a cap: a
// friend left alone with a build loop could otherwise drain an account, and
// "someone else spent your money while you were asleep" is not a bug people
// forgive.
//
// So three things are checked before a guest's turn opens a credit gate, and all
// three are server-side because the client's copy of any of them is a hint:
//
//   1. they are a LIVE, WRITABLE member of the session;
//   2. the owner has left guest AI switched ON;
//   3. the session's spend has not reached its budget.
//
// The cap is checked BEFORE the gate opens, never after. An in-flight turn that
// pushes the total slightly past the budget is recorded honestly and the NEXT
// request is the one refused — clamping mid-stream would produce a truncated
// answer the owner still paid for.

import type { H3Event } from 'h3'
import { serviceRoleClient } from './supabaseService'

export interface CollabPayer {
  /** The account the credit gate should bill. */
  payerId: string
  sessionId: string
  /** Credits left in this session's budget, for the client to show. */
  remaining: number
}

/**
 * Resolve who pays for `actorId`'s AI turn on `sessionId`.
 *
 * Returns null when this is not a collaboration turn at all (no session id) —
 * the ordinary case, where the caller bills the actor as always. THROWS when it
 * is a collaboration turn that may not proceed, so the difference between "not
 * shared" and "shared but refused" can never collapse into a silent fallback
 * that bills the wrong person.
 */
export async function resolveCollabPayer(
  _event: H3Event,
  actorId: string,
  sessionId: string | null | undefined
): Promise<CollabPayer | null> {
  const id = (sessionId ?? '').trim()
  if (!id) return null

  const db = serviceRoleClient()
  const { data: session, error } = await db
    .from('screen_collab_sessions')
    .select('id, owner_id, status, allow_edit, guest_ai_enabled, ai_budget_credits, ai_spent_credits')
    .eq('id', id)
    .maybeSingle()
  // Fail CLOSED on a ledger blip: we must never spend an account's credits on a
  // session we could not confirm.
  if (error) throw createError({ statusCode: 503, statusMessage: 'Could not check the live session' })
  if (!session) throw createError({ statusCode: 404, statusMessage: 'No such live session' })
  if (session.status !== 'live') {
    throw createError({
      statusCode: 403,
      statusMessage: 'That live session is not running',
      data: { error: session.status === 'paused' ? 'sessionPaused' : 'sessionEnded' }
    })
  }

  // The owner's own turns bill the owner by the ordinary path — no budget, no
  // switch. The budget exists to bound what GUESTS spend.
  if (session.owner_id === actorId) return null

  const { data: member } = await db
    .from('screen_collab_members')
    .select('role')
    .eq('session_id', id)
    .eq('profile_id', actorId)
    .maybeSingle()
  if (!member || member.role === 'viewer' || (!session.allow_edit && member.role !== 'owner')) {
    throw createError({
      statusCode: 403,
      statusMessage: 'You have view-only access to this screen',
      data: { error: 'readOnlyShare' }
    })
  }

  if (!session.guest_ai_enabled) {
    throw createError({
      statusCode: 402,
      statusMessage: "The host has not shared their credits for this screen",
      data: { error: 'budgetSpent' }
    })
  }

  const remaining = Math.max(0, (session.ai_budget_credits ?? 0) - (session.ai_spent_credits ?? 0))
  if (remaining <= 0) {
    throw createError({
      statusCode: 402,
      statusMessage: "The host's session budget is spent",
      data: { error: 'budgetSpent', remaining: 0 }
    })
  }

  return { payerId: session.owner_id, sessionId: id, remaining }
}

/**
 * Record what a guest's turn actually cost.
 *
 * Additive and unconditional — see the header on why the cap is a pre-check.
 * Never throws: a settle failure must not crash an already-sent response, and the
 * worst case is a session that gets slightly more than its budget once.
 */
export async function noteCollabSpend(sessionId: string, credits: number): Promise<void> {
  if (!sessionId || credits <= 0) return
  try {
    await serviceRoleClient().rpc('collab_note_ai_spend', {
      p_session: sessionId,
      p_credits: Math.round(credits)
    })
  } catch (err) {
    console.error('[nexow] collab spend', err)
  }
}
