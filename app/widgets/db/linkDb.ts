// IndexedDB persistence for Links — AI-generated glue that wires two widgets so
// an event in one drives the other. Stored in the shared 'nexow-widgets' DB (the
// `links` store, see widgetDb.getDb) so cascade-delete on widget removal runs
// against the same connection.
//
// A Link's code carries a full prompt/code version history identical in shape to
// a widget's (WidgetVersion), so the editor reuses VersionHistory.vue / CodeTab.

import { getDb, newId, pruneVersions, type WidgetVersion } from '~/widgets/db'
import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'

/** One prompt/code revision of a Link. Mirrors WidgetVersion so UI is reusable. */
export type LinkVersion = WidgetVersion

export interface Link {
  id: string
  /** Endpoint widgets. A = source, B = target (matters for one-way links). */
  sourceWidgetId: string
  targetWidgetId: string
  /** Short human label, auto-named from the first prompt like widgets. */
  title: string
  /** Disabled links stay stored but stop routing events. */
  enabled: boolean
  /** When true, events also flow B -> A (the connect() fromB/toA wires). */
  bidirectional: boolean
  versions: LinkVersion[]
  activeVersionId: string | null
  createdAt: number
  updatedAt: number
}

const LINK_STORE = 'links'

/** The active version's code, or '' if the Link has no generated code yet. */
export function activeLinkCode(link: Link): string {
  if (!link.activeVersionId) return ''
  return link.versions.find((v) => v.id === link.activeVersionId)?.code ?? ''
}

export async function getAllLinks(): Promise<Link[]> {
  if (isCloudMode()) return cloud.getAllLinks()
  const links: Link[] = await (await getDb()).getAll(LINK_STORE)
  return links.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function getLink(id: string): Promise<Link | undefined> {
  if (isCloudMode()) return cloud.getLink(id)
  return (await getDb()).get(LINK_STORE, id)
}

/** Links where the widget is either endpoint (source or target). Uses the v6
 *  endpoint indexes instead of scanning + filtering the whole store. */
export async function getLinksForWidget(widgetId: string): Promise<Link[]> {
  if (isCloudMode()) return cloud.getLinksForWidget(widgetId)
  const database = await getDb()
  const [src, tgt] = await Promise.all([
    database.getAllFromIndex(LINK_STORE, 'sourceWidgetId', widgetId) as Promise<Link[]>,
    database.getAllFromIndex(LINK_STORE, 'targetWidgetId', widgetId) as Promise<Link[]>
  ])
  const byId = new Map<string, Link>()
  for (const l of [...src, ...tgt]) byId.set(l.id, l)
  return [...byId.values()].sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Create an empty Link (no code yet) between two widgets. */
export async function addLink(input: {
  sourceWidgetId: string
  targetWidgetId: string
  title?: string
  bidirectional?: boolean
}): Promise<Link> {
  if (isCloudMode()) return cloud.addLink(input)
  const now = Date.now()
  const link: Link = {
    id: newId(),
    sourceWidgetId: input.sourceWidgetId,
    targetWidgetId: input.targetWidgetId,
    title: input.title ?? 'New link',
    enabled: true,
    bidirectional: input.bidirectional ?? false,
    versions: [],
    activeVersionId: null,
    createdAt: now,
    updatedAt: now
  }
  await (await getDb()).put(LINK_STORE, link)
  return link
}

/** Append a new code version and make it active. Atomic read-modify-write so a
 *  concurrent writer can't clobber it; history is capped like a widget's. */
export async function addLinkVersion(
  id: string,
  input: { prompt: string; code: string; parentId?: string }
): Promise<LinkVersion | null> {
  if (isCloudMode()) return cloud.addLinkVersion(id, input)
  const database = await getDb()
  const version: LinkVersion = {
    id: newId(),
    prompt: input.prompt,
    code: input.code,
    createdAt: Date.now(),
    parentId: input.parentId
  }
  const tx = database.transaction(LINK_STORE, 'readwrite')
  const link = (await tx.store.get(id)) as Link | undefined
  if (!link) return null
  link.versions = pruneVersions([...link.versions, version], version.id)
  link.activeVersionId = version.id
  link.updatedAt = Date.now()
  await tx.store.put(link)
  await tx.done
  return version
}

/** Overwrite a version's code in place (no new history entry). */
export async function updateLinkVersionCode(id: string, versionId: string, code: string): Promise<void> {
  if (isCloudMode()) return cloud.updateLinkVersionCode(id, versionId, code)
  const database = await getDb()
  const tx = database.transaction(LINK_STORE, 'readwrite')
  const link = (await tx.store.get(id)) as Link | undefined
  if (!link) return
  const version = link.versions.find((v) => v.id === versionId)
  if (!version) return
  version.code = code
  link.updatedAt = Date.now()
  await tx.store.put(link)
  await tx.done
}

/** Roll back to a previous version. */
export async function setActiveLinkVersion(id: string, versionId: string): Promise<void> {
  if (isCloudMode()) return cloud.setActiveLinkVersion(id, versionId)
  const database = await getDb()
  const tx = database.transaction(LINK_STORE, 'readwrite')
  const link = (await tx.store.get(id)) as Link | undefined
  if (!link || !link.versions.some((v) => v.id === versionId)) return
  link.activeVersionId = versionId
  link.updatedAt = Date.now()
  await tx.store.put(link)
  await tx.done
}

export async function setLinkEnabled(id: string, enabled: boolean): Promise<void> {
  if (isCloudMode()) return cloud.setLinkEnabled(id, enabled)
  const database = await getDb()
  const link: Link | undefined = await database.get(LINK_STORE, id)
  if (!link) return
  link.enabled = enabled
  link.updatedAt = Date.now()
  await database.put(LINK_STORE, link)
}

export async function setLinkBidirectional(id: string, bidirectional: boolean): Promise<void> {
  if (isCloudMode()) return cloud.setLinkBidirectional(id, bidirectional)
  const database = await getDb()
  const link: Link | undefined = await database.get(LINK_STORE, id)
  if (!link) return
  link.bidirectional = bidirectional
  link.updatedAt = Date.now()
  await database.put(LINK_STORE, link)
}

export async function renameLink(id: string, title: string): Promise<void> {
  if (isCloudMode()) return cloud.renameLink(id, title)
  const database = await getDb()
  const link: Link | undefined = await database.get(LINK_STORE, id)
  if (!link) return
  link.title = title
  link.updatedAt = Date.now()
  await database.put(LINK_STORE, link)
}

export async function deleteLink(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteLink(id)
  await (await getDb()).delete(LINK_STORE, id)
}

/** Cascade helper (also done inline in widgetDb.deleteWidgetRecord). Uses the v6
 *  endpoint indexes and a single transaction. */
export async function deleteLinksForWidget(widgetId: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteLinksForWidget(widgetId)
  const database = await getDb()
  const tx = database.transaction(LINK_STORE, 'readwrite')
  const ids = new Set<IDBValidKey>([
    ...(await tx.store.index('sourceWidgetId').getAllKeys(widgetId)),
    ...(await tx.store.index('targetWidgetId').getAllKeys(widgetId))
  ])
  for (const id of ids) await tx.store.delete(id)
  await tx.done
}
