// Privacy mode: move an entire account between the cloud (default: Supabase
// per-entity rows + encrypted vault, realtime multi-device) and this device only
// (the original IndexedDB/localStorage stack, nothing in the cloud).
//
// Both moves are DESTRUCTIVE at one end, so each follows the same discipline:
//
//  * a safety copy exists before anything is destroyed, and a FAILED safety copy
//    ABORTS the move (the recovery-snapshot invariant);
//  * the destination is written and VERIFIED while the source is still intact;
//  * only then is the source deleted (user_docs_wipe RPC / wipeLocalData).
//
// Bots are cloud automations and cannot run in privacy mode: activation snapshots
// their specs into localStorage (`nexow-bots-stash` — an OWNED key, so it rides
// privacy-mode backup files) and deletes the rows; deactivation re-inserts them
// PAUSED. Cloud connection credentials (bot_connections — brokers a bot reads and
// databases it writes to) can only be deleted, since the server never returns them,
// so the user must re-enter them after returning to cloud.
//
// Local writes that apply cloud state or wipe the device run inside
// withMirrorSuppressedAsync so they never echo back into the outbox.

import type { SupabaseClient } from '@supabase/supabase-js'
import { isCloudMode, setStorageMode } from '~/sync/mode'
import { cacheEntries, cacheGet, cacheGetAll } from '~/sync/cache'
import { enqueueDocs, flushOutbox } from '~/sync/outbox'
import {
  hydrateDeferredCollections,
  hydrateFromCloud,
  startDocFeed,
  teardownCloudReplication
} from '~/sync/replicator'
import { whenDeferredHydrated } from '~/sync/hydrationGate'
import { bundleToDocs, docsToBundle, type WorkspacesBlob } from '~/sync/shred'
import type { DocWrite } from '~/sync/docTypes'
import { META_MIGRATED_DOC_ID, META_STORAGE_MODE_DOC_ID } from '~/sync/docTypes'
import {
  connectionSecretName,
  listVaultSecrets,
  parseConnectionCredentials,
  setVaultSecrets,
  type VaultSecret
} from '~/sync/vault'
import { announceVaultChange } from '~/sync/vaultCache'
import { installLocalMirrorReplication, withMirrorSuppressedAsync, WORKSPACES_KEY } from '~/sync/localMirror'
import { liveUid, syncClient } from '~/sync/session'
import { exportBundle, importBundle, wipeLocalData, type BackupBundle } from '~/backup'
import { saveRecoverySnapshot } from '~/backup/recovery'
import { exportWidgetDb } from '~/widgets/db'
import { deleteAgent, listAgentMemories, listAgents, putAgent, putAgentMemory, type AgentMemoryRecord } from '~/agents/agentDb'
import type { Agent } from '~/agents/contract'
import { clearAllBootSnapshots } from '~/sync/bootSnapshot'
import { deleteConversation, listConversations, saveConversation } from '~/copilot/copilotDb'
import type { CopilotConversation } from '~/copilot/copilotTypes'

/** Owned (nexow-) prefix ON PURPOSE: the stash must ride privacy-mode backup files,
 *  unlike `nexow-sync-*` bookkeeping which bundles exclude. */
export const BOTS_STASH_KEY = 'nexow-bots-stash'
export const AGENTS_DEPLOY_STASH_KEY = 'nexow-agents-deploy-stash'

const CONNECTION_SECRET_PREFIX = connectionSecretName('')

/** Progress keys, reported through onProgress(step); the UI maps them to
 *  account.privacy.steps.* labels. */
export type PrivacyProgressStep =
  // activation (cloud → local)
  | 'flush'
  | 'secrets'
  | 'snapshot'
  | 'import'
  | 'verify'
  | 'bots'
  | 'collab'
  | 'profile'
  | 'wipe-cloud'
  // deactivation (local → cloud)
  | 'export'
  | 'upload'
  | 'vault'
  | 'restore-bots'
  | 'wipe-local'
  | 'hydrate'

export type PrivacyProgress = (step: PrivacyProgressStep) => void

/**
 * End every session this account hosts and leave every one it joined.
 *
 * Ending is a tombstone, not a delete (migration 0129), so the owner keeps
 * everything — their client has been mirroring the projection into their own
 * docs throughout. Guests simply lose access, which is the correct outcome: the
 * account is going local and can no longer participate.
 *
 * Throws on failure, so activation aborts rather than half-completing.
 */
async function endLiveCollabSessions(
  client: NonNullable<ReturnType<typeof syncClient>>,
  userId: string
): Promise<void> {
  const { data, error } = await client
    .from('screen_collab_sessions')
    .select('id, owner_id')
    .neq('status', 'ended')
  if (error) {
    throw new Error('Could not close your live shared screens — check your connection and try again')
  }
  for (const row of data ?? []) {
    const rpc = row.owner_id === userId
      ? client.rpc('end_collab_session', { p_session: row.id })
      : client.rpc('leave_collab_session', { p_session: row.id })
    const { error: err } = await rpc
    if (err) throw new Error('Could not close your live shared screens — try again')
  }
}

export interface ActivatePrivacySummary {
  /** Vault rows that could not be decrypted server-side (key rotation) — these
   *  credentials did NOT make it to the device and need re-entry. */
  undecryptable: string[]
  /** How many bots were snapshotted (and deleted from the cloud). */
  botsStashed: number
  /** Set when the device move fully succeeded but the cloud copy could not be
   *  deleted — privacy mode is ON, the wipe should be retried. */
  cloudWipeError?: string
}

export interface DeactivatePrivacySummary {
  /** How many stashed bots were re-created (paused). */
  botsRestored: number
  /** The stash could not be re-inserted; the stash key was kept for a retry. */
  botsRestoreFailed: boolean
}

/** Thrown when a move fails AFTER the point of no return for bots: their cloud rows
 *  and cloud connection credentials are already deleted (irreversibly, by design), so the UI
 *  must not claim "nothing was lost". Everything else was reverted/untouched. */
export class BotsAlreadyRemovedError extends Error {}

// Single-flight: the two moves share one busy latch — a second call while either
// is running is a programming error surfaced loudly, not queued.
let _busy = false

export function privacyMoveInFlight(): boolean {
  return _busy
}

/** ~1 debounce window, so any trailing layout/settings persist lands in
 *  localStorage (and, via the mirror patch, in the outbox) before we flush. */
function settle(): Promise<void> {
  return new Promise((r) => setTimeout(r, 260))
}

// ---------------------------------------------------------------------------------
// Pure halves (node-testable)
// ---------------------------------------------------------------------------------

/**
 * Fold the decrypted vault secrets into a docsToBundle() output: each
 * 'connection:<id>' row becomes that connection's plaintext credentials map, and
 * everything else (the BYOK 'anthropic' key) lands in bundle.secrets. This is the
 * one sanctioned plaintext boundary — the bundle goes straight into device-sealed
 * stores (importConnections/importSecrets re-seal under the device key).
 */
export function mergeVaultSecretsIntoBundle(bundle: BackupBundle, secrets: VaultSecret[]): BackupBundle {
  for (const s of secrets) {
    if (s.name.startsWith(CONNECTION_SECRET_PREFIX)) {
      const connectionId = s.name.slice(CONNECTION_SECRET_PREFIX.length)
      const conn = bundle.connections.find((c) => c.id === connectionId)
      const credentials = parseConnectionCredentials(s.value)
      if (conn && credentials) conn.credentials = credentials
    } else {
      bundle.secrets.push({ name: s.name, value: s.value })
    }
  }
  bundle.includesSecrets = true
  return bundle
}

/**
 * Snapshot the account's bots into the localStorage stash, then delete the cloud
 * rows (bots + bot_connections). Those credentials cannot be stashed — the server
 * never returns them — so deleting bot_connections is irreversible by design.
 * An existing stash is only overwritten when this run actually read rows, so a
 * retry after a partial failure can't clobber the original snapshot with [].
 */
export async function stashAndDeleteBots(client: SupabaseClient, userId: string): Promise<number> {
  const { data, error } = await client.from('bots').select('*')
  if (error) throw new Error(`Could not read your bots: ${error.message}`)
  const rows = data ?? []
  if (rows.length) {
    try {
      localStorage.setItem(BOTS_STASH_KEY, JSON.stringify(rows))
    } catch {
      throw new Error('Could not stash your bots on this device — nothing was deleted')
    }
  }
  const delBots = await client.from('bots').delete().eq('user_id', userId)
  if (delBots.error) throw new Error(`Could not remove your bots from the cloud: ${delBots.error.message}`)
  const delConns = await client.from('bot_connections').delete().eq('user_id', userId)
  if (delConns.error) {
    throw new Error(`Could not remove your cloud connection credentials: ${delConns.error.message}`)
  }
  return rows.length
}

/**
 * Re-create the stashed bots, PAUSED (their cloud connection credentials were deleted on
 * activation and must be re-entered before enabling). Clears the stash only after
 * a successful insert; throws otherwise so the caller can keep the stash for a
 * retry.
 */
export async function restoreStashedBots(client: SupabaseClient, userId: string): Promise<number> {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(BOTS_STASH_KEY)
  } catch {
    return 0
  }
  if (!raw) return 0
  let rows: unknown[]
  try {
    const parsed = JSON.parse(raw)
    rows = Array.isArray(parsed) ? parsed : []
  } catch {
    rows = []
  }
  const inserts = rows
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({
      ...(typeof r.id === 'string' && r.id ? { id: r.id } : {}),
      user_id: userId,
      title: typeof r.title === 'string' ? r.title : 'Untitled bot',
      kind: typeof r.kind === 'string' ? r.kind : 'processor',
      spec: r.spec ?? {},
      schedule: typeof r.schedule === 'string' ? r.schedule : '*/15 * * * *',
      delivery: Array.isArray(r.delivery) ? r.delivery : [],
      // Carry the database sink back too: a bot with 'db' delivery and no sink is
      // rejected by bots_db_sink_chk, which would fail the whole restore insert.
      // Its connection id dangles until the user re-enables that database — the
      // same deal as the broker credentials, and the bot comes back paused anyway.
      db_sink: r.db_sink ?? null,
      enabled: false
    }))
  if (inserts.length) {
    const { error } = await client.from('bots').insert(inserts)
    if (error) throw new Error(`Could not re-create your bots: ${error.message}`)
  }
  try {
    localStorage.removeItem(BOTS_STASH_KEY)
  } catch {
    /* stale stash is harmless — the next restore inserts idempotently by id */
  }
  return inserts.length
}

/**
 * Snapshot the account's agent deployments into a localStorage stash. The rows
 * themselves are deleted by user_docs_wipe() (0069 extends it) at the end of
 * activation — the client can't delete them directly (owner-read-only table).
 * Same only-overwrite-when-read guard as the bots stash.
 */
export async function stashAgentDeployments(client: SupabaseClient): Promise<number> {
  const { data, error } = await client.from('agent_deployments').select('snapshot')
  if (error) throw new Error(`Could not read your agent deployments: ${error.message}`)
  const rows = (data ?? []).map((r) => (r as { snapshot: unknown }).snapshot).filter(Boolean)
  if (rows.length) {
    try {
      localStorage.setItem(AGENTS_DEPLOY_STASH_KEY, JSON.stringify(rows))
    } catch {
      throw new Error('Could not stash your agent deployments on this device — nothing was moved')
    }
  }
  return rows.length
}

/**
 * Re-deploy the stashed agent snapshots, PAUSED (like bots: nothing runs — or
 * spends — until the user explicitly resumes). Goes through the deploy route
 * because agent_deployments is owner-read-only. Clears the stash only after every
 * snapshot landed; throws otherwise so the caller keeps it for a retry.
 */
export async function restoreStashedAgentDeployments(): Promise<number> {
  let raw: string | null = null
  try {
    raw = localStorage.getItem(AGENTS_DEPLOY_STASH_KEY)
  } catch {
    return 0
  }
  if (!raw) return 0
  let specs: unknown[]
  try {
    const parsed = JSON.parse(raw)
    specs = Array.isArray(parsed) ? parsed : []
  } catch {
    specs = []
  }
  let restored = 0
  for (const spec of specs) {
    if (!spec || typeof spec !== 'object') continue
    await $fetch('/api/agents/deploy', { method: 'POST', body: { spec, paused: true } })
    restored++
  }
  try {
    localStorage.removeItem(AGENTS_DEPLOY_STASH_KEY)
  } catch {
    /* stale stash is harmless — deploys are idempotent upserts by agent id */
  }
  return restored
}

/**
 * Remote-apply hook for the `meta` collection (registered by the auth plugin):
 * when another device activates privacy mode, it wipes user_docs and leaves a
 * {mode:'local'} sentinel behind. A device still running cloud replication MUST
 * stop immediately — its outbox would otherwise silently re-create rows in the
 * cloud the user just emptied — and reboot through the profile-driven boot path.
 * Returns true when a teardown+reload was triggered (injectable reload for tests).
 */
export function handleRemoteStorageMode(
  ids: string[],
  reload: () => void = () => window.location.reload()
): boolean {
  if (!ids.includes(META_STORAGE_MODE_DOC_ID)) return false
  const doc = cacheGet<{ mode?: string }>('meta', META_STORAGE_MODE_DOC_ID)
  if (doc?.mode !== 'local' || !isCloudMode()) return false
  teardownCloudReplication()
  void clearAllBootSnapshots()
  setStorageMode('local')
  reload()
  return true
}

// ---------------------------------------------------------------------------------
// Activation: cloud → this device only
// ---------------------------------------------------------------------------------

export async function activatePrivacyMode(onProgress?: PrivacyProgress): Promise<ActivatePrivacySummary> {
  if (_busy) throw new Error('A storage move is already running')
  _busy = true
  try {
    return await doActivate(onProgress)
  } finally {
    _busy = false
  }
}

async function doActivate(onProgress?: PrivacyProgress): Promise<ActivatePrivacySummary> {
  if (!isCloudMode()) throw new Error('Privacy mode is already active')
  const client = syncClient()
  if (!client) throw new Error('Not connected — reload and try again')
  const userId = await liveUid()
  if (!userId) throw new Error('Your session expired — sign in again to change storage')

  // 0. LIVE SHARED SCREENS COME DOWN FIRST.
  //
  //    A local-only account must not leave its own widget code and build
  //    conversations sitting in cloud projection rows — that is precisely what
  //    privacy mode promises not to do. Ending owned sessions and leaving joined
  //    ones before the data move (rather than after) means a failure here aborts
  //    the whole activation, instead of switching the account local while its
  //    work is still readable by other people.
  onProgress?.('collab')
  await endLiveCollabSessions(client, userId)

  //    Phones are PAID provider resources (a rented number, a cloud device) that a
  //    cloud wipe cannot release — and `user_docs_wipe()` refuses while one is
  //    provisioned (0170). Refuse here first, with a reason the person can act on.
  const { count: phoneCount } = await client.from('phones').select('id', { count: 'exact', head: true }).eq('user_id', userId)
  if ((phoneCount ?? 0) > 0) {
    throw new Error('Delete your phones before turning on privacy mode')
  }

  // 1. Everything the user just edited must be IN the cloud rows before we treat
  //    them as the source of truth.
  onProgress?.('flush')
  await settle()
  if (!(await flushOutbox())) {
    throw new Error('Could not deliver your latest changes to the cloud — check your connection and try again')
  }

  // 2. The vault plaintext. THROWS on network failure: moving without the keys
  //    would wipe the only decryptable copy of every credential.
  onProgress?.('secrets')
  const { secrets, undecryptable } = await listVaultSecrets()

  // 3. Assemble the whole-account bundle from the doc cache + vault.
  //
  //    The cache must be COMPLETE first: version history and chat threads are pulled
  //    after the boot (DEFERRED_HYDRATION_COLLECTIONS), and bundling before they land
  //    would move an account to this device with its widgets' history missing — then
  //    delete the cloud copy. Awaited here, not assumed: this is the one place where
  //    "not hydrated yet" would be unrecoverable.
  //
  //    JSON round-trip: the cache holds the canonical objects and the snapshot/import
  //    below must never see a reactive proxy or share references with it.
  await whenDeferredHydrated()
  const bundle = mergeVaultSecretsIntoBundle(
    JSON.parse(
      JSON.stringify(
        docsToBundle({ get: cacheGet, getAll: cacheGetAll, entries: cacheEntries }, Date.now())
      )
    ) as BackupBundle,
    secrets
  )

  // 4. Safety copy on the DEVICE (the cloud copy is about to stop existing). A
  //    failed safety copy aborts the move — the invariant.
  onProgress?.('snapshot')
  const snap = await saveRecoverySnapshot(bundle, 'import')
  if (!snap) {
    throw new Error('Could not save a recovery snapshot on this device — nothing was moved')
  }

  // 5-8. The device-write phase. Mode flips FIRST so every store write below
  // dispatches to IndexedDB; the cloud stays intact until step 9, so any failure
  // here reverts to cloud mode with nothing lost.
  setStorageMode('local')
  let botsStashed = 0
  try {
    onProgress?.('import')
    await withMirrorSuppressedAsync(() => importBundle(bundle))

    // Agents + Copilot history live outside the bundle: clean-replace their local
    // stores from the cloud docs. Themes need no step of their own — they are
    // per-key settings docs ('nexow-appearance-theme-<id>') and rode the bundle's
    // localStorage map.
    for (const a of await listAgents()) await deleteAgent(a.id)
    for (const agent of cacheGetAll<Agent>('agent')) {
      if (!(await putAgent(agent))) throw new Error('Could not store your agents on this device')
    }
    // Their persistent memory rides the same hand-carry (doc → IDB memory store).
    for (const mem of cacheGetAll<AgentMemoryRecord>('agent-memory')) {
      if (!(await putAgentMemory(mem))) throw new Error('Could not store your agent memory on this device')
    }
    for (const c of await listConversations()) await deleteConversation(c.id)
    for (const conv of cacheGetAll<CopilotConversation>('copilot')) {
      if (!(await saveConversation(conv))) {
        throw new Error('Could not store your Copilot history on this device')
      }
    }

    // 6. Verify the read-back before anything cloud-side is touched.
    onProgress?.('verify')
    const dump = await exportWidgetDb() // mode is 'local' → reads IndexedDB
    // Widgets, and the wiring that only makes sense alongside them: a Link or an
    // Attachment that fails to land is invisible (the widget still renders, it just
    // stops reacting), so counting widgets alone would call a lossy move a success.
    for (const [label, got, expected] of [
      ['widgets', dump.widgets?.length ?? 0, cacheGetAll('widget').length],
      ['links', dump.links?.length ?? 0, cacheGetAll('link').length],
      ['attachments', dump.attachments?.length ?? 0, cacheGetAll('attachment').length]
    ] as const) {
      if (got !== expected) {
        throw new Error(
          `The device copy is incomplete (${got}/${expected} ${label}) — the cloud copy was left untouched`
        )
      }
    }

    // 7. Bots: stash specs on the device, delete the cloud rows. Broker
    //    credentials cannot be recovered — stated in the UX. Agent deployments are
    //    stashed the same way; their rows fall with user_docs_wipe() in step 9.
    onProgress?.('bots')
    botsStashed = await stashAndDeleteBots(client, userId)
    await stashAgentDeployments(client)

    // 8. The profile now says this account boots local everywhere.
    onProgress?.('profile')
    const { error: profileError } = await client
      .from('profiles')
      .update({ storage_mode: 'local' })
      .eq('id', userId)
    if (profileError) {
      // Past step 7: the bots and their cloud credentials are already gone from
      // the cloud (unrecoverable by design) — surface that honestly instead of the
      // generic "nothing was lost" copy.
      throw new BotsAlreadyRemovedError(
        `Could not switch your account to device storage: ${profileError.message}`
      )
    }
  } catch (e) {
    // The cloud rows are still authoritative — put the running app back on them.
    setStorageMode('cloud')
    throw e
  }

  // 9. Delete the cloud copy (user_docs + user_secrets + legacy snapshot rows) and
  //    best-effort the legacy `sync` bucket objects. The feed is torn down first so
  //    nothing re-applies half-deleted cloud state onto the fresh local mirrors.
  onProgress?.('wipe-cloud')
  teardownCloudReplication()
  await clearAllBootSnapshots()
  const { error: wipeError } = await client.rpc('user_docs_wipe')
  // The mode sentinel — written AFTER the wipe so it survives it. The account's
  // OTHER live devices still run cloud replication and would silently re-upload
  // rows after the wipe; their doc feed applies this row and tears down (see
  // handleRemoteStorageMode). One bookkeeping row, no user data. Best-effort:
  // devices that miss it learn the mode from the profile at next boot.
  try {
    await client.from('user_docs').upsert(
      {
        user_id: userId,
        collection: 'meta',
        doc_id: META_STORAGE_MODE_DOC_ID,
        data: { mode: 'local' },
        deleted: false,
        origin: null
      },
      { onConflict: 'user_id,collection,doc_id' }
    )
  } catch {
    /* best-effort */
  }
  try {
    const { data: objects } = await client.storage.from('sync').list(userId)
    const paths = (objects ?? []).map((o) => `${userId}/${o.name}`)
    if (paths.length) await client.storage.from('sync').remove(paths)
  } catch {
    /* legacy leftovers — best-effort */
  }

  return {
    undecryptable,
    botsStashed,
    ...(wipeError ? { cloudWipeError: wipeError.message } : {})
  }
}

/** Retry the cloud deletion after an activation whose device move succeeded but
 *  whose user_docs_wipe call failed (summary.cloudWipeError). */
export async function retryCloudWipe(): Promise<void> {
  const client = syncClient()
  if (!client) throw new Error('Not connected — reload and try again')
  const userId = await liveUid()
  if (!userId) throw new Error('Your session expired — sign in again')
  const { error } = await client.rpc('user_docs_wipe')
  if (error) throw new Error(`Could not delete the cloud copy: ${error.message}`)
}

// ---------------------------------------------------------------------------------
// Deactivation: this device → cloud
// ---------------------------------------------------------------------------------

export async function deactivatePrivacyMode(onProgress?: PrivacyProgress): Promise<DeactivatePrivacySummary> {
  if (_busy) throw new Error('A storage move is already running')
  _busy = true
  try {
    return await doDeactivate(onProgress)
  } finally {
    _busy = false
  }
}

async function doDeactivate(onProgress?: PrivacyProgress): Promise<DeactivatePrivacySummary> {
  if (isCloudMode()) throw new Error('Cloud storage is already active')
  const client = syncClient()
  if (!client) throw new Error('Not connected — reload and try again')
  const userId = await liveUid()
  if (!userId) throw new Error('Your session expired — sign in again to change storage')

  // 1. Snapshot the device while it is still the source of truth.
  onProgress?.('export')
  await settle()
  const bundle = await exportBundle({ includeSecrets: true })
  const agents = await listAgents()
  const conversations = await listConversations()
  // Themes ride bundle.local as per-key settings docs — nothing extra to collect.

  // 2. Shred into doc writes; credentials split off for the encrypted vault.
  const { writes, connectionCredentials, byokSecrets } = bundleToDocs(bundle)
  const docWrites: DocWrite[] = [
    ...writes,
    ...agents.map((a): DocWrite => ({ collection: 'agent', docId: a.id, data: a })),
    ...(await listAgentMemories()).map((m): DocWrite => ({ collection: 'agent-memory', docId: m.id, data: m })),
    ...conversations.map((c): DocWrite => ({ collection: 'copilot', docId: c.id, data: c })),
    // The account is cloud again. Re-establish the migration marker (the activation
    // wipe deleted it; without it the next boot would re-union the legacy snapshot
    // over these fresh rows) and flip the mode sentinel for other devices.
    { collection: 'meta', docId: META_MIGRATED_DOC_ID, data: { at: Date.now() } },
    { collection: 'meta', docId: META_STORAGE_MODE_DOC_ID, data: { mode: 'cloud' } }
  ]

  // 3. Credentials into the server-encrypted vault FIRST (plaintext only in transit
  //    over the auth-gated route; never into user_docs).
  //
  //    Order matters across DEVICES, not just here. The connection docs are live the
  //    instant they flush: another device's replicator applies them, refreshes its
  //    vault — which at that moment still has no rows — and marks every one of those
  //    connections `credentialsUnavailable`. That flag is only cleared by a later
  //    reload, and this flow announced nothing afterwards, so the peer was left with a
  //    full list of connections that could never authenticate. Writing the secrets
  //    before the docs means the vault is already correct whenever a peer looks.
  onProgress?.('vault')
  await setVaultSecrets([
    ...connectionCredentials.map((c) => ({
      name: connectionSecretName(c.connectionId),
      value: JSON.stringify(c.credentials)
    })),
    ...byokSecrets
  ])

  // Tell the account's other devices the vault moved: setVaultSecrets writes rows
  // directly (not through vaultCacheSet), so nothing has bumped the marker they
  // listen on. Without it a peer that already listed these connections keeps its
  // pre-write vault snapshot. Announced here so it rides the same batch as the docs.
  announceVaultChange()

  // 4. Upload. A failed flush aborts with the local copy untouched.
  onProgress?.('upload')
  enqueueDocs(docWrites)
  if (!(await flushOutbox())) {
    throw new Error('Could not upload your data to the cloud — nothing on this device was changed')
  }

  // 5. Bots and agent deployments come back paused. Best-effort: a failed insert
  //    must not strand the user in privacy mode — the stashes are kept (and
  //    re-written after the wipe below) so a later retry can still restore them.
  onProgress?.('restore-bots')
  let botsRestored = 0
  let botsRestoreFailed = false
  let stashCarry: string | null = null
  let agentStashCarry: string | null = null
  try {
    botsRestored = await restoreStashedBots(client, userId)
  } catch (e) {
    botsRestoreFailed = true
    console.warn('[nexow] could not restore stashed bots', e)
    try {
      stashCarry = localStorage.getItem(BOTS_STASH_KEY)
    } catch {
      stashCarry = null
    }
  }
  try {
    await restoreStashedAgentDeployments()
  } catch (e) {
    console.warn('[nexow] could not restore stashed agent deployments', e)
    try {
      agentStashCarry = localStorage.getItem(AGENTS_DEPLOY_STASH_KEY)
    } catch {
      agentStashCarry = null
    }
  }

  // 6. The profile flips before the wipe — if this fails, the device copy is
  //    still whole and the move can simply be retried.
  onProgress?.('profile')
  const { error: profileError } = await client
    .from('profiles')
    .update({ storage_mode: 'cloud' })
    .eq('id', userId)
  if (profileError) {
    throw new Error(`Could not switch your account to cloud storage: ${profileError.message}`)
  }

  // 7. The device copy leaves; the cloud takes over live, without a reload.
  onProgress?.('wipe-local')
  await withMirrorSuppressedAsync(() => wipeLocalData())
  if (stashCarry != null) {
    // wipeLocalData cleared every owned key — put the unrestored stash back.
    try {
      localStorage.setItem(BOTS_STASH_KEY, stashCarry)
    } catch {
      /* the bots are gone with the stash — already flagged in the summary */
    }
  }
  if (agentStashCarry != null) {
    try {
      localStorage.setItem(AGENTS_DEPLOY_STASH_KEY, agentStashCarry)
    } catch {
      /* the deployments are gone with the stash — the agents themselves survive */
    }
  }
  setStorageMode('cloud')
  installLocalMirrorReplication()

  onProgress?.('hydrate')
  // No offline snapshot: the copy on disk is the pre-privacy cloud, and opening
  // it here would throw away the device-only workspace this move just uploaded.
  await hydrateFromCloud({ offlineSnapshot: false })
  startDocFeed(userId)
  // The other half (previews, usage, notices, widget history). hydrateFromCloud closes
  // the hydration gate; only this reopens it, and every whole-record read waits on it —
  // so a deactivation that skipped this would leave the app back in cloud mode with its
  // version rails and delete path blocked.
  void hydrateDeferredCollections()

  // Publish the layout this device carried out of privacy mode to its AUTHORITATIVE home
  // (public.workspace_layouts) rather than leaving it to a side effect.
  //
  // Deactivation writes legacy 'workspaces'/'screen' docs, and the replicator used to
  // adopt those into the live canvas — which then pushed them into workspace_layouts. That
  // incidental route is gone (it was also the bug: it let a stale pre-cutover blob from
  // ANY device clobber the authoritative layout account-wide). hydrateFromCloud has just
  // rebuilt the localStorage mirror from those docs, so pushing it here is the explicit,
  // scoped version of the same intent — and it goes through the compare-and-set, so a
  // peer editing concurrently is merged against instead of overwritten.
  try {
    const { startLayoutSync, queueLayoutPush, flushLayoutPush } = await import('~/sync/layoutSync')
    const { adoptWorkspacesBlob } = await import('~/sync/replicator')
    const { createDefaultState, cancelWorkspacesPersist } = await import('~/composables/widgets/useDashboards')
    // Capture the carried-out layout BEFORE the reconcile below: startLayoutSync
    // adopts an existing cloud row remote-wins, which rewrites the mirror this blob
    // is read from.
    const raw = localStorage.getItem(WORKSPACES_KEY)
    // This session booted down the privacy branch, so the layout sync was never
    // started — without starting it here, queueLayoutPush silently no-ops (_uid
    // unset, _reconciled false) and the carried layout never reaches its
    // authoritative row: it lived in this device's localStorage only, and the next
    // reconcile reverted every dashboard to the stale pre-privacy cloud layout.
    await startLayoutSync(userId, adoptWorkspacesBlob, createDefaultState)
    // The reconcile may have adopted the STALE pre-privacy cloud row into the live
    // canvas, arming its debounced persist — which would push that stale tree right
    // back over the blob we are about to publish. Kill the timer before queueing.
    cancelWorkspacesPersist()
    if (raw) {
      const carried = JSON.parse(raw) as WorkspacesBlob
      queueLayoutPush(carried)
      const outcome = await flushLayoutPush()
      // Land the carried blob in the live canvas too, replacing any stale adoption:
      // on 'pushed' it IS authoritative; on 'retry' it is still queued and will win
      // the retry. Only 'adopted' means a peer's concurrent write beat us — the
      // canvas already holds theirs, leave it.
      if (outcome !== 'adopted') adoptWorkspacesBlob(carried)
    }
  } catch (err) {
    // Non-fatal: the mirror is correct, so the first canvas mutation pushes it instead.
    console.warn('[nexow] could not publish the layout after leaving privacy mode', err)
  }
  // Dynamic import: rehydrateWorkspace drags the whole composable layer with it,
  // which node-env tests of this module's pure halves must not load.
  const { rehydrateWorkspace } = await import('~/composables/account/rehydrateWorkspace')
  await rehydrateWorkspace()

  return { botsRestored, botsRestoreFailed }
}
