// Deleting the account for real — the client side of POST /api/account/delete.
//
// The route decides everything that matters (who may, in what order, what is
// kept anonymized — see server/api/account/delete.post.ts and migration 0157).
// This only turns its answers into the few outcomes the dialog can act on:
//
//   ok        deleted (or already was): leave the device.
//   reauth    no second factor, last sign-in too old → sign in again.
//   stepUp    second factor not cleared recently → ask for the code.
//   confirm   the typed confirmation was refused.
//   auth      no session at all.
//   network   the request never got an answer.
//   server    anything else — `step` says how far it got, when it says.

/** The word typed to confirm; `@username` is accepted too. Same on mobile. */
export const ACCOUNT_DELETION_WORD = 'DELETE'

/** sessionStorage flag: "open the delete dialog once signed in". Set by the public
 *  deletion page and by an OAuth re-sign-in, read once by the danger zone. */
export const DELETE_ACCOUNT_INTENT_KEY = 'nexow-delete-account-intent'

export type AccountDeletionOutcome =
  | { ok: true }
  | { ok: false; reason: 'reauth' | 'stepUp' | 'confirm' | 'auth' | 'network' }
  | { ok: false; reason: 'server'; step?: string; message?: string }

/** Whether [typed] is what the server will accept, so the button can wait for it. */
export function deletionConfirmationMatches(typed: string, username: string | null | undefined): boolean {
  const value = typed.trim()
  if (value === ACCOUNT_DELETION_WORD) return true
  const handle = username?.trim().toLowerCase()
  return !!handle && value.toLowerCase() === `@${handle}`
}

export async function requestAccountDeletion(confirm: string): Promise<AccountDeletionOutcome> {
  try {
    await $fetch<unknown>('/api/account/delete', { method: 'POST', body: { confirm } })
    return { ok: true }
  } catch (err) {
    const e = err as { statusCode?: number; status?: number; data?: { statusMessage?: string; data?: Record<string, unknown> } }
    const status = e.statusCode ?? e.status
    if (!status) return { ok: false, reason: 'network' }
    const data = e.data?.data ?? {}
    if (status === 401) return { ok: false, reason: 'auth' }
    if (status === 400) return { ok: false, reason: 'confirm' }
    if (status === 403 && data.stepUp) return { ok: false, reason: 'stepUp' }
    if (status === 403 && data.reauth) return { ok: false, reason: 'reauth' }
    return {
      ok: false,
      reason: 'server',
      step: typeof data.step === 'string' ? data.step : undefined,
      message: e.data?.statusMessage
    }
  }
}

/** Read-and-clear the "open the delete dialog" intent. */
export function takeDeleteAccountIntent(): boolean {
  try {
    const set = sessionStorage.getItem(DELETE_ACCOUNT_INTENT_KEY) === '1'
    if (set) sessionStorage.removeItem(DELETE_ACCOUNT_INTENT_KEY)
    return set
  } catch {
    return false
  }
}

export function setDeleteAccountIntent(): void {
  try {
    sessionStorage.setItem(DELETE_ACCOUNT_INTENT_KEY, '1')
  } catch {
    /* private mode: the dialog simply won't reopen on its own */
  }
}
