// Tab-scoped anti-loop / anti-nag guards for cloud sync.
//
// Both live in sessionStorage (per tab, cleared on close) rather than localStorage:
// they exist to stop a single BOOT sequence from repeating itself, not to remember a
// decision across days.
//
// Pure + a thin sessionStorage helper (guarded by a typeof check) so it unit-tests in
// a node env like reconcile.ts.

const RECONCILE_SNOOZE_KEY = 'nexow-sync-reconcile-snoozed'
// HARD anti-loop guard. A pull applies the cloud snapshot then reloads the page so the
// in-memory singletons re-read storage; the auth plugin re-runs reconcile on every boot,
// so a pull that keeps being re-selected for the SAME revision would reload forever (the
// X-logo splash → ~92% → reload loop). We stamp the revision we last reloaded FOR and
// refuse to pull-reload that exact revision twice in one session — converging to a no-op
// instead. A genuinely newer cloud revision has a different stamp, so legitimate catch-up
// pulls are unaffected.
const PULL_RELOAD_KEY = 'nexow-sync-pull-reload'

function session(): Storage | null {
  return typeof sessionStorage === 'undefined' ? null : sessionStorage
}

// ---- reconcile snooze ------------------------------------------------------

/** User dismissed the merge sheet — suppress auto re-prompts for this tab session. */
export function reconcileSnoozed(): boolean {
  return session()?.getItem(RECONCILE_SNOOZE_KEY) === '1'
}

export function snoozeReconcile(): void {
  session()?.setItem(RECONCILE_SNOOZE_KEY, '1')
}

/** Clear the snooze — the user explicitly asked to sync/review, so a sheet they
 *  dismissed earlier must not suppress the one they just requested. */
export function clearReconcileSnooze(): void {
  session()?.removeItem(RECONCILE_SNOOZE_KEY)
}

// ---- pull → reload loop stop -----------------------------------------------

/** Stamp the revision we're about to pull + reload for, so the post-reload reconcile can
 *  detect (and refuse) a repeat pull-reload of the same revision. */
export function markPullReload(revision: number): void {
  session()?.setItem(PULL_RELOAD_KEY, String(revision))
}

/** Did this tab session already pull + reload for exactly this revision? Pulling it
 *  again would loop, so the caller converges to a no-op instead of reloading. */
export function alreadyPulledReload(revision: number): boolean {
  return session()?.getItem(PULL_RELOAD_KEY) === String(revision)
}

// ---- establish decline (scenario 1) ----------------------------------------

// Unlike the two above, this one is DURABLE (localStorage, account-scoped): "no, don't
// upload my local work" is a decision, not a boot artefact, and re-asking on every launch
// would be exactly the kind of nagging modal this whole area exists to kill. Cleared the
// moment the user pushes deliberately (the Save button), which reads as consent.
// `nexow-sync-*` is excluded from the synced bundle, so this never leaves the device.
const ESTABLISH_DECLINED_KEY = 'nexow-sync-establish-declined'

function local(): Storage | null {
  return typeof localStorage === 'undefined' ? null : localStorage
}

/** Did this user already decline to seed the cloud from this device? */
export function establishDeclined(accountId: string): boolean {
  return local()?.getItem(ESTABLISH_DECLINED_KEY) === accountId
}

export function declineEstablish(accountId: string): void {
  local()?.setItem(ESTABLISH_DECLINED_KEY, accountId)
}

/** Forget the decline — the user pushed on purpose, so they want the cloud seeded. */
export function clearEstablishDecline(): void {
  local()?.removeItem(ESTABLISH_DECLINED_KEY)
}
