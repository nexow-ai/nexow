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
  // A widget is replicated as THREE collections, not one row. See WIDGET_CHILD_SEP.
  | 'widget' // the widget HEAD: activeVersionId + meta (+ inline versions/chat on legacy rows)
  | 'widget-version' // one doc per version — append-only, immutable
  | 'widget-chat' // one doc per chat message — append-only
  | 'library' // LibraryEntry
  | 'group' // GroupLibraryEntry
  // Saved SCREENS / WORKSPACES (ScreenLibraryEntry / WorkspaceLibraryEntry): copies
  // of a dashboard setup, publishable to the marketplace. Named '-lib' because
  // 'screen' and 'workspaces' above already mean the LIVE layout tree.
  | 'screen-lib'
  | 'workspace-lib'
  | 'link' // Link (inter-widget glue code)
  | 'attachment' // WidgetAttachment (declared Connection/Bot/Agent wiring, no glue code)
  | 'state' // per-widget ctx.setState payload
  // Durable per-widget key/value items (ctx.store): one doc per key
  // (doc_id = widgetId:key), so concurrent devices merge per item instead of
  // last-write-wins over one blob. Authored content — journalled, fast tier.
  | 'widget-data'
  | 'thumbnail' // rendered preview (small JPEG data URL)
  // The native home screen widget summary (ctx.glance.set). Written by the SERVER
  // (POST /api/widgets/glance validates it), never by this client; registered so
  // deleting a widget can tombstone it with the rest. See app/native/glanceContract.ts.
  | 'glance'
  | 'usage' // token-usage events (append-only)
  // Platform notices (append-only): every badge unlock, promo, tip, alert and error the
  // platform surfaced. Account history, not chrome — see app/account/noticeDb.ts.
  | 'notice'
  | 'settings' // one doc per durable localStorage settings key ({ v: string })
  | 'agent' // Agent records
  | 'agent-memory' // per-agent persistent memory (doc_id = agent id, { text, updatedAt })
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
 * Separator in a child doc's id: `<widgetId>:<childId>` for the 'widget-version' and
 * 'widget-chat' collections.
 *
 * WHY A WIDGET IS THREE COLLECTIONS. It used to be ONE row holding the head, the whole
 * chat thread and every code version. That single row was the unit of replication AND the
 * unit of last-writer-wins conflict resolution, which broke in four ways at once:
 *
 *  1. Two writers could not both survive. Every mutation rebuilt the entire record from
 *     the local cache and upserted it, so a peer's chat turn and the build sweep's
 *     committed version could not coexist — whoever flushed last silently erased the
 *     other's turns AND versions. `versions` is an append-only list; LWW is simply the
 *     wrong merge for it.
 *  2. Write amplification. A one-line chat message re-uploaded every version's full code.
 *     A widget with 100 iterations re-sent all 100 code bodies per keystroke-batch.
 *  3. The record grew without bound. pruneVersions protects the active version's whole
 *     parent chain, and every caller sets parentId to the previous active version — so
 *     the chain IS the entire history and the 50-cap never fired for real usage.
 *  4. Latency coupling. The chat (small, urgent, user-authored) shared a debounce tier
 *     with code versions (large, rare), so the first message waited a full second.
 *
 * Per-message and per-version docs are append-only by construction: two devices adding
 * different messages touch different doc_ids, so both land with no merge at all. That is
 * exactly what conversation→code→version traceability needs.
 */
export const WIDGET_CHILD_SEP = ':'

/** Compose a child doc id. */
export function widgetChildId(widgetId: string, childId: string): string {
  return `${widgetId}${WIDGET_CHILD_SEP}${childId}`
}

/** The widget a child doc belongs to, or null if the id isn't a child id. Splits on the
 *  FIRST separator: widget ids are uuids (no colon), child ids never introduce one. */
export function widgetIdOfChild(docId: string): string | null {
  const i = docId.indexOf(WIDGET_CHILD_SEP)
  return i > 0 ? docId.slice(0, i) : null
}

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
  // A chat message is small, user-authored and the thing a second device is waiting to
  // see, so it gets the FASTEST tier in the app. It used to share the 1000ms 'widget'
  // tier with multi-megabyte code records purely because it lived in the same row — which
  // is why the very first message had a full second in which closing the tab lost it.
  'widget-chat': 150,
  // Versions are immutable once written, so there is nothing to coalesce; get them
  // durable promptly (a build is expensive to lose) without being interactive-urgent.
  'widget-version': 400,
  library: 1000,
  group: 1000,
  'screen-lib': 1000,
  'workspace-lib': 1000,
  link: 1000,
  // Same rarity/weight profile as link — a declared wiring change, not per-keystroke churn.
  attachment: 1000,
  // Authored rows get an interactive tier; the state blob keeps its slower
  // network tier while both forms are journalled immediately on this device.
  'widget-data': 400,
  settings: 500,
  agent: 1000,
  // Agent-authored but small and bounded (8k chars) — a run's memory_write should be
  // durable promptly so a scheduled run on the server sees what the Test tab stored.
  'agent-memory': 1000,
  copilot: 2000,
  connection: 500,
  state: 3000,
  thumbnail: 5000,
  glance: 5000,
  usage: 3000,
  // Rare (a handful per session) and each row is a fact about the account's history, so
  // there is nothing to coalesce and little to save by waiting — but it is never
  // interactive-urgent either: nobody is watching for it to land.
  notice: 1000,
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
 * high-volume derived blobs several times a second. The rule is "would a
 * user notice this was gone?" — authored content yes, derived/telemetry no.
 *
 * `state` includes irreplaceable input drafts, preferences, timers and progress.
 * It must survive a tab close even though its remote network tier stays slow.
 */
export const JOURNALLED_COLLECTIONS: ReadonlySet<DocCollection> = new Set<DocCollection>([
  'workspaces',
  'screen',
  'widget',
  'widget-chat',
  'widget-version',
  'library',
  'group',
  'screen-lib',
  'workspace-lib',
  'link',
  'attachment',
  'widget-data',
  'state',
  'settings',
  'agent',
  'agent-memory',
  'copilot',
  'connection',
  'bots-stash',
  // Notices look telemetry-shaped but are not: a badge unlock the user was told about
  // once and never again is unrecoverable if its write dies with the tab, and the
  // volume (a few rows a session) makes journalling them free.
  'notice',
  'meta'
])

/** doc_ids in the `meta` collection. Never mirrored to localStorage, never part of
 *  a bundle — pure account-level sync bookkeeping. */
export const META_MIGRATED_DOC_ID = 'migrated'
/** Written once the account's legacy automations (bots + agents) have been converted
 *  into app widgets AND every row was marked server-side (plan Part M3). Until it
 *  exists the runner re-runs on every boot — creation is idempotent (widgetId ==
 *  source id), so a retry costs one round trip and never duplicates a widget. */
export const META_APPS_MIGRATED_DOC_ID = 'apps-migrated'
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
  // The Kwami blob (Copilot → Kwami: skin, colors, shape, surface, spin). A
  // per-account preference in the same sense as a theme — your companion should
  // look the same on your other device — so it syncs.
  'nexow-kwami-blob',
  // Which Kwami avatar (blob, black hole, eye, Jarvis, Eleven, particle face) and the looks of
  // the non-blob ones + the stage's scene; and how Kwami SOUNDS (voice, persona,
  // language, soul). Same reasoning as the blob: your companion follows you.
  'nexow-kwami-avatar',
  'nexow-kwami-voice',
  'nexow-panels-hidden',
  'nexow-panel-button-labels',
  // Panel BEHAVIOUR (Settings → General: the switcher, overlay mode, resize handles)
  // and the rail's auto-hide. Per-account preferences that windowScope.ts already
  // documents as "stay in localStorage and keep syncing" — they were only ever half
  // of that, because nothing listed them here. Panel WIDTHS stay per-window.
  'nexow-panels-switcher',
  'nexow-panels-overlay',
  'nexow-panels-resizable',
  'nexow-panels-same-size',
  'nexow-workspace-rail-autohide',
  // The dock pill, whose own docstring calls it "a per-account preference": which
  // shortcuts it hosts, its button size, its position fraction along the edge,
  // whether it folds when idle and whether it renders at all. The toolbar's
  // equivalents below have replicated since the rewrite; the dock replaced the
  // floating action dock after it and was never added.
  'nexow-dock-items',
  'nexow-dock-pos',
  'nexow-dock-size',
  'nexow-dock-autohide',
  'nexow-dock-visible',
  'nexow-toolbar-hidden',
  'nexow-toolbar-tray-visible',
  // The tray's ring POSITION (nexow-toolbar-pos: { edge, pos }) is deliberately
  // device-local — a phone wants bottom, a desktop the panel border, and syncing
  // that geometry yanks the smaller screen onto the larger one's layout. LEGACY
  // '-offset' (pre-ring key) stays listed so old cloud docs still drain/tombstone;
  // nothing writes it any more, and the inbound mirror ignores unknown settings.
  'nexow-toolbar-offset',
  'nexow-header-autohide',
  'nexow-resize-neighbors',
  // Settings → General "Address bar": whether the URL mirrors the app's location.
  // A per-account preference like the panel toggles above — someone who wants a
  // clean address bar wants it on every device they sign in to.
  'nexow-url-sync',
  // Settings → General "Performance data": whether anonymous performance samples may be sent.
  // Replicated so an opt-out follows the account to every device, not just the browser it was
  // made in.
  'nexow-share-performance',
  // Newest device sign-in this account has already been alerted about (Settings →
  // Devices). Replicated ON PURPOSE and not device-local: it is what stops every
  // device the account owns from independently announcing the same new phone.
  'nexow-devices-seen-at',
  'nexow-widget-chat-prefs',
  // The widget Library's folders ("Trabajo", "Ocio"…). The entries carry which folders
  // they sit in; this is the list of folders itself, so it must follow the account too.
  'nexow-library-folders',
  // Settings → General default models (text / image / video), see useAiModel.
  'nexow-ai-default-text',
  'nexow-ai-default-image',
  'nexow-ai-default-video',
  'nexow-copilot-prefs',
  'nexow-copilot-crt',
  'nexow-copilot-active',
  'nexow-copilot-tab',
  // Last active workspace + per-workspace active screen (useDashboards' `view`,
  // mirrored to localStorage — see LAST_ACTIVE_WORKSPACE_KEY/LAST_ACTIVE_SCREEN_KEY).
  // Same "opens where you left off, not live-applied" contract as the copilot pointers
  // just above: a fresh device/tab boots onto them, but a peer's move never yanks an
  // already-open window to another screen.
  'nexow-active-workspace',
  'nexow-active-screen',
  // The open thread tabs. Replicated for the same reason as the active pointer (a
  // fresh device opens where you left off) and, like it, deliberately NOT re-applied
  // live — see the applier in supabase-auth.client.ts.
  'nexow-copilot-tabs',
  // Once-per-account flags (not once-per-device): the post-signup tour, and what
  // the robot's interview collected (so a replay greets you by name).
  'nexow-onboarding-seen',
  'nexow-onboarding-answers',
  // The signup-credit celebration after the tour. Per-account so a second device
  // (or a Settings → replay) never re-parties (see useSignupBonus).
  'nexow-signup-bonus-seen',
  // The built-in examples have been seeded for this ACCOUNT. Per-account for the same
  // reason the tour is: signing in on a second device must not hand you a second
  // "Examples" workspace (see useStarterPack).
  'nexow-starter-seeded',
  'nexow-tips-enabled',
  // Settings → General interface zoom (±25% browser-zoom equivalent). Per-account
  // so a preferred scale follows you; 100% is the default when unset.
  'nexow-ui-zoom'
])

/** Per-venue browser-direct flags ('nexow:<key>-direct'), per-theme records
 *  ('nexow-appearance-theme-<id>', see themeStore.ts) and per-custom-panel
 *  records ('nexow-custom-panel-<uuid>', see ~/panels/customPanelStore.ts) also
 *  replicate as settings docs — non-secret prefs a user expects to follow their
 *  account. (The panel's widget itself rides the widget collections; the record
 *  here is just its identity card.) */
export function isSettingsDocKey(key: string): boolean {
  return (
    SETTINGS_DOC_KEYS.has(key)
    || key.startsWith('nexow-appearance-theme-')
    || key.startsWith('nexow-custom-panel-')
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
