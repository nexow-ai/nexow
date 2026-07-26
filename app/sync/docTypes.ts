// The replicated-document model behind cloud mode.
//
// Every durable client entity is one row in Supabase `public.user_docs`, keyed
// (user_id, collection, doc_id) with a jsonb payload. This module is the registry:
// which collections exist, how eagerly each one's writes flush, and the row shape
// shared by the cache / outbox / replicator. Pure types + constants — no I/O — so
// it imports cleanly into node tests.

/** Every replicated collection. Adding one: register its flush tier here and (if it
 *  needs UI invalidation on remote changes) an applier in replicator.ts. */
export type DocCollection =
  | 'workspaces' // the workspace tree meta (single doc, doc_id 'tree')
  | 'screen' // one doc per dashboard: widgets geometry + groups (group ops stay atomic)
  | 'widget' // WidgetRecord — versions + chat, pruned client-side as today
  | 'library' // LibraryEntry
  | 'group' // GroupLibraryEntry
  // Saved SCREENS / WORKSPACES (ScreenLibraryEntry / WorkspaceLibraryEntry): copies
  // of a dashboard setup, publishable to the marketplace. Named '-lib' because
  // 'screen' and 'workspaces' above already mean the LIVE layout tree.
  | 'screen-lib'
  | 'workspace-lib'
  | 'link' // Link (inter-widget glue code)
  | 'state' // per-widget ctx.setState payload
  | 'thumbnail' // rendered preview (small JPEG data URL)
  | 'usage' // token-usage events (append-only)
  | 'settings' // one doc per durable localStorage settings key ({ v: string })
  | 'agent' // Agent records
  | 'copilot' // Copilot conversations (attachments stripped — see sanitizers)
  | 'connection' // Connection metadata WITHOUT credentials (secrets live in user_secrets)
  | 'bots-stash' // bot specs snapshotted during privacy-mode activation only
  | 'meta' // account-level sync bookkeeping (migration marker, storage-mode sentinel)

/** One replicated row, as the client sees it. */
export interface DocRow {
  collection: DocCollection
  docId: string
  /** The entity payload; null on tombstones. */
  data: unknown
  deleted: boolean
  /** Writer's device:tab id (echo suppression); null on rows written before tracking. */
  origin: string | null
  /** Server-clock write time (ISO) — the LWW authority and catch-up watermark. */
  updatedAt: string
}

/** A queued local write (tombstone when data is null). */
export interface DocWrite {
  collection: DocCollection
  docId: string
  data: unknown | null
}

/** The single doc_id used by single-doc collections. */
export const TREE_DOC_ID = 'tree'

/**
 * Trailing-debounce flush window per collection (ms). Tiers mirror the churn profile
 * the old snapshot sync learned the hard way (telemetry must not hammer the network):
 * layout/settings are interactive and small → fast; widget records are heavy but
 * rare → medium; state/thumbnails/usage are telemetry-adjacent churn → slow.
 */
export const FLUSH_TIER_MS: Record<DocCollection, number> = {
  workspaces: 400,
  screen: 400,
  widget: 1000,
  library: 1000,
  group: 1000,
  'screen-lib': 1000,
  'workspace-lib': 1000,
  link: 1000,
  settings: 500,
  agent: 1000,
  copilot: 2000,
  connection: 500,
  state: 3000,
  thumbnail: 5000,
  usage: 3000,
  'bots-stash': 500,
  meta: 500
}

/**
 * Collections whose queued writes are JOURNALLED to localStorage, so a tab that dies
 * before its debounce window elapses replays them on the next boot instead of losing
 * them.
 *
 * Why not everything: the queue is serialized synchronously on each enqueue, so
 * journalling the telemetry tiers would mean re-serializing base64 thumbnails and
 * ctx.state blobs several times a second for data nobody misses. The rule is "would a
 * user notice this was gone?" — authored content yes, derived/telemetry no.
 *
 * `state` is a deliberate omission despite being user-affecting: it is re-derivable by
 * the widget on next run, and it is the highest-churn collection in the app.
 */
export const JOURNALLED_COLLECTIONS: ReadonlySet<DocCollection> = new Set<DocCollection>([
  'workspaces',
  'screen',
  'widget',
  'library',
  'group',
  'screen-lib',
  'workspace-lib',
  'link',
  'settings',
  'agent',
  'copilot',
  'connection',
  'bots-stash',
  'meta'
])

/** doc_ids in the `meta` collection. Never mirrored to localStorage, never part of
 *  a bundle — pure account-level sync bookkeeping. */
export const META_MIGRATED_DOC_ID = 'migrated'
export const META_STORAGE_MODE_DOC_ID = 'storage-mode'
/** Bumped on every vault mutation. `user_secrets` is deliberately NOT in the realtime
 *  publication (ciphertext rows, service-role writes), so a credential save is
 *  invisible to the doc feed — this marker is what carries "the vault moved" to the
 *  account's other devices. Payload is non-secret bookkeeping ONLY (a revision and
 *  the writing tab's origin): never a secret name, never a value. */
export const META_VAULT_REV_DOC_ID = 'vault-rev'

/**
 * The durable settings keys replicated as `settings` docs (doc_id = the localStorage
 * key). Audited from the old sync domains inventory: dead keys ('nexow-theme',
 * 'nexow-settings' — no writer exists) dropped; real prefs that were misfiled as
 * ephemeral (copilot model/prefs/active pointer) promoted. Window-scoped view state
 * ('*-open', panel widths, nexow-window-view) and ephemeral chrome stay device-local
 * on purpose — syncing them would yank sibling windows around (the windowScope
 * lesson).
 */
export const SETTINGS_DOC_KEYS: ReadonlySet<string> = new Set([
  'nexow-locale',
  'nexow-appearance',
  // LEGACY named-themes array: kept so old docs drain/tombstone; live themes are
  // per-key 'nexow-appearance-theme-<id>' (prefix rule in isSettingsDocKey).
  'nexow-appearance-themes',
  'nexow-shortcut-overrides',
  'nexow-panels-hidden',
  'nexow-panel-button-labels',
  'nexow-toolbar-hidden',
  'nexow-toolbar-tray-visible',
  'nexow-toolbar-offset',
  'nexow-header-autohide',
  'nexow-resize-neighbors',
  'nexow-widget-chat-prefs',
  'nexow-ai-mode',
  'nexow-ai-model',
  'nexow-copilot-model',
  'nexow-copilot-prefs',
  'nexow-copilot-crt',
  'nexow-copilot-active',
  'nexow-copilot-tab'
])

/** Per-venue browser-direct flags ('nexow:<key>-direct') and per-theme records
 *  ('nexow-appearance-theme-<id>', see themeStore.ts) also replicate as settings
 *  docs — non-secret prefs a user expects to follow their account. */
export function isSettingsDocKey(key: string): boolean {
  return (
    SETTINGS_DOC_KEYS.has(key)
    || key.startsWith('nexow-appearance-theme-')
    || (key.startsWith('nexow:') && key.endsWith('-direct'))
  )
}

/** Supabase row → DocRow. Tolerates unknown collections (forward compat: a newer
 *  client may write collections this build doesn't know — carry them opaquely). */
export function rowFromRecord(r: {
  collection: string
  doc_id: string
  data: unknown
  deleted: boolean
  origin: string | null
  updated_at: string
}): DocRow {
  return {
    collection: r.collection as DocCollection,
    docId: r.doc_id,
    data: r.data,
    deleted: !!r.deleted,
    origin: r.origin ?? null,
    updatedAt: r.updated_at
  }
}
