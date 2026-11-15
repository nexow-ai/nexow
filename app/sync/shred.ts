// Shredding and reassembly between the app's blob shapes and per-entity docs.
//
// Two seams meet here:
//
//  * The WORKSPACES blob ('nexow:workspaces:v1') — the one coarse blob in the app.
//    For realtime multi-monitor editing it is decomposed into one `workspaces` tree
//    doc (workspace list + screen order) plus one `screen` doc per dashboard, so two
//    monitors editing different screens write different rows and never LWW-clobber
//    each other. Group operations mutate members + the group together, which is why
//    the unit is the SCREEN, not the widget — a screen doc applies atomically.
//
//  * The BackupBundle — the canonical whole-account shape (backups, privacy-mode
//    moves, legacy snapshot migration). bundleToDocs/docsToBundle convert an entire
//    account between the two worlds.
//
// Everything here is pure data transformation; callers own I/O and diffing.

import type { Dashboard, Workspace } from '~/composables/widgets/useDashboards'
import type { BackupBundle } from '~/backup'
import type { WidgetDbDump } from '~/widgets/db'
import type { Connection } from '~/connections/connectionTypes'
import type { DocCollection, DocWrite } from '~/sync/docTypes'
import { TREE_DOC_ID, isSettingsDocKey, widgetChildId, widgetIdOfChild } from '~/sync/docTypes'

/** The persisted (content-only) blob shape: workspaces without active pointers. */
export interface WorkspacesBlob {
  schemaVersion?: number
  workspaces: Omit<Workspace, 'activeDashboardId'>[]
}

/** The `workspaces` tree doc: everything about the tree EXCEPT screen contents. */
export interface WorkspaceTreeDoc {
  schemaVersion?: number
  workspaces: { id: string; name: string; icon?: string; dashboardIds: string[] }[]
}

/** Decompose a workspaces blob into its tree doc + one doc per screen. */
export function shredWorkspacesBlob(blob: WorkspacesBlob): {
  tree: WorkspaceTreeDoc
  screens: Map<string, Dashboard>
} {
  const screens = new Map<string, Dashboard>()
  const tree: WorkspaceTreeDoc = {
    schemaVersion: blob.schemaVersion,
    workspaces: blob.workspaces.map((ws) => {
      for (const d of ws.dashboards) screens.set(d.id, d)
      return {
        id: ws.id,
        name: ws.name,
        ...(ws.icon !== undefined ? { icon: ws.icon } : {}),
        dashboardIds: ws.dashboards.map((d) => d.id)
      }
    })
  }
  return { tree, screens }
}

/**
 * Reassemble the content blob from a tree doc + screen docs. Screens missing from
 * `screens` (e.g. a tombstoned doc racing a stale tree) are dropped; normalize()
 * downstream guarantees every workspace keeps at least one screen. Returns null when
 * there is no tree — an account with nothing in the cloud yet.
 */
export function assembleWorkspacesBlob(
  tree: WorkspaceTreeDoc | undefined,
  screens: ReadonlyMap<string, Dashboard>
): WorkspacesBlob | null {
  if (!tree) return null
  return {
    schemaVersion: tree.schemaVersion,
    workspaces: tree.workspaces.map((ws) => ({
      id: ws.id,
      name: ws.name,
      ...(ws.icon !== undefined ? { icon: ws.icon } : {}),
      dashboards: ws.dashboardIds
        .map((id) => screens.get(id))
        .filter((d): d is Dashboard => !!d)
    }))
  }
}

/**
 * Diff a freshly-persisted workspaces blob against the currently-cached docs and
 * return the writes that converge them: changed tree/screens as upserts, vanished
 * screens as tombstones. JSON-string comparison — same content model the cross-tab
 * adoption uses.
 */
export function diffWorkspacesBlob(
  blob: WorkspacesBlob,
  cachedTree: WorkspaceTreeDoc | undefined,
  cachedScreens: ReadonlyMap<string, unknown>
): DocWrite[] {
  const { tree, screens } = shredWorkspacesBlob(blob)
  const writes: DocWrite[] = []
  if (JSON.stringify(tree) !== JSON.stringify(cachedTree ?? null)) {
    writes.push({ collection: 'workspaces', docId: TREE_DOC_ID, data: tree })
  }
  for (const [id, screen] of screens) {
    const cached = cachedScreens.get(id)
    if (JSON.stringify(screen) !== JSON.stringify(cached ?? null)) {
      writes.push({ collection: 'screen', docId: id, data: screen })
    }
  }
  for (const id of cachedScreens.keys()) {
    if (!screens.has(id)) writes.push({ collection: 'screen', docId: id, data: null })
  }
  return writes
}

// ---------------------------------------------------------------------------------
// BackupBundle <-> docs
// ---------------------------------------------------------------------------------

/** id extractor per widget-dump store (they disagree on key field names). */
function idOf(record: unknown, field: string): string | null {
  const v = (record as Record<string, unknown> | null)?.[field]
  return typeof v === 'string' && v ? v : null
}

/**
 * Explode a whole-account bundle into doc writes (legacy snapshot migration and
 * privacy-mode deactivation both feed through here). Connection CREDENTIALS are
 * returned separately — they go to the encrypted vault, never into user_docs.
 * Widget LOGS are deliberately dropped: they are device telemetry and are not
 * replicated in cloud mode.
 */
export function bundleToDocs(bundle: BackupBundle): {
  writes: DocWrite[]
  connectionCredentials: { connectionId: string; credentials: Record<string, string> }[]
  byokSecrets: { name: string; value: string }[]
} {
  const writes: DocWrite[] = []
  const push = (collection: DocCollection, docId: string | null, data: unknown) => {
    if (docId) writes.push({ collection, docId, data })
  }

  const w = bundle.widgets ?? ({} as WidgetDbDump)
  // A bundle carries ASSEMBLED WidgetRecords (the portable shape — it restores into
  // IndexedDB too), but cloud mode stores a widget as head + per-version + per-message
  // docs. Decompose here so a legacy migration or a privacy→cloud move lands in the split
  // form; writing the assembled record as one 'widget' doc would work (assembleRecord
  // still reads inline fields) but would recreate the monolithic row this split removed.
  for (const r of w.widgets ?? []) {
    const widgetId = idOf(r, 'widgetId')
    if (!widgetId) continue
    // The head is the record minus what moves into child docs: the shape the doc store's
    // headOnly writes. Listing fields by hand kept only activeVersionId and meta, dropping
    // lineage, origin, ancestry, app, api, icon, repo and the rest. A privacy→cloud move
    // then gave every widget a fresh lineage at its next commit, and with it lost the
    // backend deployment keyed by the old one.
    const { versions: _versions, chat: _chat, ...head } = r
    push('widget', widgetId, { ...head, widgetId, versions: [], activeVersionId: r.activeVersionId ?? null })
    for (const v of r.versions ?? []) {
      push('widget-version', widgetChildId(widgetId, v.id), { widgetId, version: v })
    }
    ;(r.chat ?? []).forEach((m, seq) => {
      push('widget-chat', widgetChildId(widgetId, m.id), { widgetId, seq, message: m })
    })
  }
  for (const r of w.library ?? []) push('library', idOf(r, 'id'), r)
  for (const r of w.links ?? []) push('link', idOf(r as Record<string, unknown>, 'id'), r)
  for (const r of w.attachments ?? []) push('attachment', idOf(r as Record<string, unknown>, 'id'), r)
  for (const r of w.state ?? []) push('state', idOf(r, 'widgetId'), r)
  for (const r of w.data ?? []) {
    const widgetId = idOf(r, 'widgetId')
    if (widgetId && typeof r.key === 'string') push('widget-data', widgetChildId(widgetId, r.key), r)
  }
  for (const r of w.groups ?? []) push('group', idOf(r, 'id'), r)
  for (const r of w.usage ?? []) push('usage', idOf(r as Record<string, unknown>, 'id'), r)
  for (const r of w.notices ?? []) push('notice', idOf(r as Record<string, unknown>, 'id'), r)
  for (const r of w.thumbnails ?? []) push('thumbnail', idOf(r, 'id'), r)
  for (const r of w.screenLibrary ?? []) push('screen-lib', idOf(r, 'id'), r)
  for (const r of w.workspaceLibrary ?? []) push('workspace-lib', idOf(r, 'id'), r)

  // The localStorage map: the workspaces blob shreds into tree + screens; durable
  // settings keys become settings docs; everything else (ephemeral chrome) stays
  // device-local by design.
  const local = bundle.local ?? {}
  const rawBlob = local['nexow:workspaces:v1']
  if (rawBlob) {
    try {
      const blob = JSON.parse(rawBlob) as WorkspacesBlob
      if (blob?.workspaces?.length) {
        const { tree, screens } = shredWorkspacesBlob(blob)
        push('workspaces', TREE_DOC_ID, tree)
        for (const [id, screen] of screens) push('screen', id, screen)
      }
    } catch {
      /* an unreadable layout blob migrates as nothing rather than poisoning the move */
    }
  }
  for (const [key, value] of Object.entries(local)) {
    if (isSettingsDocKey(key)) push('settings', key, { v: value })
  }

  const connectionCredentials: { connectionId: string; credentials: Record<string, string> }[] = []
  for (const conn of bundle.connections ?? []) {
    const { credentials, ...meta } = conn
    const hasCredentials = !!credentials && Object.keys(credentials).length > 0
    push('connection', conn.id, { ...meta, hasCredentials })
    if (hasCredentials) connectionCredentials.push({ connectionId: conn.id, credentials })
  }

  return { writes, connectionCredentials, byokSecrets: bundle.secrets ?? [] }
}

/** The doc-side inputs docsToBundle reads — a plain snapshot of the cache. */
export interface DocSnapshot {
  get(collection: DocCollection, docId: string): unknown
  getAll(collection: DocCollection): unknown[]
  entries(collection: DocCollection): [string, unknown][]
}

/**
 * Rebuild whole WidgetRecords from the split doc form (head + 'widget-version' +
 * 'widget-chat'). Mirrors cloudDb.assembleRecord, including the legacy fallback for
 * pre-split heads that still carry `versions`/`chat` inline.
 *
 * Kept here rather than imported from cloudDb because shred is pure and cloudDb owns the
 * live cache + outbox; duplicating ~20 lines is cheaper than the dependency.
 */
function assembleWidgetRecords(snapshot: DocSnapshot): WidgetDbDump['widgets'] {
  type Head = { widgetId: string, activeVersionId: string | null, versions?: unknown[], chat?: unknown[], meta?: unknown }
  const versionsBy = new Map<string, { seq: number, value: unknown }[]>()
  const chatBy = new Map<string, { seq: number, value: unknown }[]>()

  for (const [docId, doc] of snapshot.entries('widget-version')) {
    const owner = widgetIdOfChild(docId)
    const version = (doc as { version?: unknown } | null)?.version
    if (!owner || !version) continue
    const createdAt = Number((version as { createdAt?: unknown }).createdAt ?? 0)
    const list = versionsBy.get(owner) ?? []
    list.push({ seq: createdAt, value: version })
    versionsBy.set(owner, list)
  }
  for (const [docId, doc] of snapshot.entries('widget-chat')) {
    const owner = widgetIdOfChild(docId)
    const d = doc as { seq?: unknown, message?: unknown } | null
    if (!owner || !d?.message) continue
    const list = chatBy.get(owner) ?? []
    list.push({ seq: Number(d.seq ?? 0), value: d.message })
    chatBy.set(owner, list)
  }

  const ids = new Set<string>([...versionsBy.keys(), ...chatBy.keys()])
  const heads = new Map<string, Head>()
  for (const [docId, doc] of snapshot.entries('widget')) {
    heads.set(docId, (doc ?? { widgetId: docId, activeVersionId: null }) as Head)
    ids.add(docId)
  }

  const ordered = (list: { seq: number, value: unknown }[] | undefined) =>
    (list ?? []).sort((a, b) => a.seq - b.seq).map((e) => e.value)

  return [...ids].map((widgetId) => {
    const head = heads.get(widgetId)
    const versions = ordered(versionsBy.get(widgetId))
    const chat = ordered(chatBy.get(widgetId))
    return {
      ...(head ?? {}),
      widgetId,
      activeVersionId: head?.activeVersionId ?? null,
      versions: versions.length ? versions : (head?.versions ?? []),
      ...((chat.length ? chat : head?.chat ?? []).length
        ? { chat: chat.length ? chat : head?.chat }
        : {})
    }
  }) as WidgetDbDump['widgets']
}

/**
 * Reassemble a BackupBundle from the doc cache (privacy-mode activation). The
 * caller merges vault-decrypted credentials into `connections` and `secrets`
 * afterwards — this function only shapes what lives in user_docs. Logs are absent
 * in cloud mode, so the dump carries an empty list.
 */
export function docsToBundle(snapshot: DocSnapshot, exportedAt: number): BackupBundle {
  const tree = snapshot.get('workspaces', TREE_DOC_ID) as WorkspaceTreeDoc | undefined
  const screens = new Map<string, Dashboard>(
    snapshot.entries('screen').map(([id, d]) => [id, d as Dashboard])
  )
  const blob = assembleWorkspacesBlob(tree, screens)

  const local: Record<string, string> = {}
  if (blob) local['nexow:workspaces:v1'] = JSON.stringify(blob)
  for (const [key, doc] of snapshot.entries('settings')) {
    const v = (doc as { v?: unknown } | null)?.v
    if (typeof v === 'string') local[key] = v
  }

  const connections = snapshot.getAll('connection').map((meta) => {
    const { hasCredentials: _drop, ...rest } = (meta ?? {}) as Record<string, unknown>
    return { ...rest, credentials: {} } as unknown as Connection
  })

  const widgets: WidgetDbDump = {
    // Re-ASSEMBLE each widget from its head + child docs: a bundle must carry whole
    // WidgetRecords, because it also has to restore into the monolithic IndexedDB driver.
    widgets: assembleWidgetRecords(snapshot),
    logs: [],
    library: snapshot.getAll('library') as WidgetDbDump['library'],
    links: snapshot.getAll('link'),
    attachments: snapshot.getAll('attachment'),
    state: snapshot.getAll('state') as WidgetDbDump['state'],
    data: snapshot.getAll('widget-data') as WidgetDbDump['data'],
    groups: snapshot.getAll('group') as WidgetDbDump['groups'],
    usage: snapshot.getAll('usage'),
    notices: snapshot.getAll('notice'),
    thumbnails: snapshot.getAll('thumbnail') as WidgetDbDump['thumbnails'],
    screenLibrary: snapshot.getAll('screen-lib') as WidgetDbDump['screenLibrary'],
    workspaceLibrary: snapshot.getAll('workspace-lib') as WidgetDbDump['workspaceLibrary']
  }

  return {
    format: 'nexow-backup',
    bundleVersion: 1,
    exportedAt,
    includesSecrets: true,
    local,
    widgets,
    connections,
    secrets: []
  }
}
