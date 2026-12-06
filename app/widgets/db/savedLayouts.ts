// Saved layouts: the group, screen and workspace libraries.

import { isCloudMode } from '~/sync/mode'
import * as cloud from '~/sync/cloudDb'
import type { AssetOrigin, ScreenPayload } from '~/marketplace/assetTypes'
import type { ScreenLibraryEntry, ScreenResumeSource, WidgetMeta, WidgetVersion, WorkspaceLibraryEntry } from './types'
import { GROUP_LIBRARY_STORE, SCREEN_LIBRARY_STORE, WORKSPACE_LIBRARY_STORE, db, uid } from './connection'

// ---------------------------------------------------------------------------
// Group library — saved, reusable groups (a layout + each member's full version
// history, so a saved group can be redeployed as fresh independent widgets).
// ---------------------------------------------------------------------------

/** One member of a saved group: its title, cloned version history, and its
 *  content-relative geometry (so the arrangement is restored on redeploy). */
export interface GroupLibraryMember {
  title: string
  versions: WidgetVersion[]
  activeVersionId: string | null
  fx: number
  fy: number
  fw: number
  fh: number
}

export interface GroupLibraryEntry {
  id: string
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
  createdAt: number
  updatedAt: number
  /** Automatic close only; ref is the archived member's index string. */
  resumeSources?: ScreenResumeSource[]
}

export async function saveGroupToLibrary(input: {
  title: string
  layout: 'tabs' | 'mosaic' | 'group'
  members: GroupLibraryMember[]
  resumeSources?: ScreenResumeSource[]
}): Promise<GroupLibraryEntry> {
  if (isCloudMode()) return cloud.saveGroupToLibrary(input)
  const now = Date.now()
  const entry: GroupLibraryEntry = {
    id: uid(),
    title: input.title,
    layout: input.layout,
    members: input.members,
    createdAt: now,
    updatedAt: now,
    ...(input.resumeSources ? { resumeSources: JSON.parse(JSON.stringify(input.resumeSources)) as ScreenResumeSource[] } : {})
  }
  await (await db()).put(GROUP_LIBRARY_STORE, entry)
  return entry
}

/** Every saved group, most recently updated first. */
export async function getGroupLibrary(): Promise<GroupLibraryEntry[]> {
  if (isCloudMode()) return cloud.getGroupLibrary()
  const entries: GroupLibraryEntry[] = await (await db()).getAll(GROUP_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function renameGroupLibraryEntry(id: string, title: string): Promise<void> {
  if (isCloudMode()) return cloud.renameGroupLibraryEntry(id, title)
  const database = await db()
  const entry: GroupLibraryEntry | undefined = await database.get(GROUP_LIBRARY_STORE, id)
  if (!entry) return
  entry.title = title
  entry.updatedAt = Date.now()
  await database.put(GROUP_LIBRARY_STORE, entry)
}

export async function deleteGroupLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteGroupLibraryEntry(id)
  await (await db()).delete(GROUP_LIBRARY_STORE, id)
}

// ---------------------------------------------------------------------------
// Screen library — saved dashboard configurations (see ScreenLibraryEntry).
// ---------------------------------------------------------------------------

export async function saveScreenToLibrary(input: {
  title: string
  screen: ScreenPayload
  meta?: WidgetMeta
  origin?: AssetOrigin
  resumeSources?: ScreenResumeSource[]
}): Promise<ScreenLibraryEntry> {
  if (isCloudMode()) return cloud.saveScreenToLibrary(input)
  const now = Date.now()
  const entry: ScreenLibraryEntry = {
    id: uid(),
    title: input.title,
    screen: input.screen,
    createdAt: now,
    updatedAt: now,
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.origin ? { origin: input.origin } : {}),
    ...(input.resumeSources ? { resumeSources: JSON.parse(JSON.stringify(input.resumeSources)) as ScreenResumeSource[] } : {})
  }
  await (await db()).put(SCREEN_LIBRARY_STORE, entry)
  return entry
}

/** Every saved screen, most recently updated first. */
export async function getScreenLibrary(): Promise<ScreenLibraryEntry[]> {
  if (isCloudMode()) return cloud.getScreenLibrary()
  const entries: ScreenLibraryEntry[] = await (await db()).getAll(SCREEN_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

/** Patch a saved screen's editable fields (rename, discovery metadata, and the
 *  provenance stamp a publish writes back). Atomic read-modify-write, like the
 *  other mutators, so a concurrent writer can't clobber it. */
export async function updateScreenLibraryEntry(
  id: string,
  patch: { title?: string; meta?: WidgetMeta; origin?: AssetOrigin }
): Promise<void> {
  if (isCloudMode()) return cloud.updateScreenLibraryEntry(id, patch)
  const database = await db()
  const tx = database.transaction(SCREEN_LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as ScreenLibraryEntry | undefined
  if (!entry) return
  if (patch.title !== undefined) entry.title = patch.title
  if (patch.meta !== undefined) entry.meta = patch.meta
  if (patch.origin !== undefined) entry.origin = patch.origin
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

export async function deleteScreenLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteScreenLibraryEntry(id)
  await (await db()).delete(SCREEN_LIBRARY_STORE, id)
}

// ---------------------------------------------------------------------------
// Workspace library — saved multi-screen workspaces.
// ---------------------------------------------------------------------------

export async function saveWorkspaceToLibrary(input: {
  title: string
  icon?: string
  screens: ScreenPayload[]
  meta?: WidgetMeta
  origin?: AssetOrigin
}): Promise<WorkspaceLibraryEntry> {
  if (isCloudMode()) return cloud.saveWorkspaceToLibrary(input)
  const now = Date.now()
  const entry: WorkspaceLibraryEntry = {
    id: uid(),
    title: input.title,
    screens: input.screens,
    createdAt: now,
    updatedAt: now,
    ...(input.icon ? { icon: input.icon } : {}),
    ...(input.meta ? { meta: input.meta } : {}),
    ...(input.origin ? { origin: input.origin } : {})
  }
  await (await db()).put(WORKSPACE_LIBRARY_STORE, entry)
  return entry
}

/** Every saved workspace, most recently updated first. */
export async function getWorkspaceLibrary(): Promise<WorkspaceLibraryEntry[]> {
  if (isCloudMode()) return cloud.getWorkspaceLibrary()
  const entries: WorkspaceLibraryEntry[] = await (await db()).getAll(WORKSPACE_LIBRARY_STORE)
  return entries.sort((a, b) => b.updatedAt - a.updatedAt)
}

export async function updateWorkspaceLibraryEntry(
  id: string,
  patch: { title?: string; icon?: string; meta?: WidgetMeta; origin?: AssetOrigin }
): Promise<void> {
  if (isCloudMode()) return cloud.updateWorkspaceLibraryEntry(id, patch)
  const database = await db()
  const tx = database.transaction(WORKSPACE_LIBRARY_STORE, 'readwrite')
  const entry = (await tx.store.get(id)) as WorkspaceLibraryEntry | undefined
  if (!entry) return
  if (patch.title !== undefined) entry.title = patch.title
  if (patch.icon !== undefined) entry.icon = patch.icon
  if (patch.meta !== undefined) entry.meta = patch.meta
  if (patch.origin !== undefined) entry.origin = patch.origin
  entry.updatedAt = Date.now()
  await tx.store.put(entry)
  await tx.done
}

export async function deleteWorkspaceLibraryEntry(id: string): Promise<void> {
  if (isCloudMode()) return cloud.deleteWorkspaceLibraryEntry(id)
  await (await db()).delete(WORKSPACE_LIBRARY_STORE, id)
}
