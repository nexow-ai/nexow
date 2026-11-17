import { shallowRef } from 'vue'
import type { DataSession, DataSessionInfo, DataSource } from './contracts'
import { dataRpc } from './contracts'
import { isDataSourcePath } from './source'
import { versionFiles, type WidgetFile } from '~/widgets/files'
import { widgetChildId } from '~/sync/docTypes'
import { isCloudMode } from '~/sync/mode'
import { liveUid, syncClient, uid } from '~/sync/session'
import { beginWidgetDataOperation } from '~/widgets/db/operationScope'

/** An archive resumes the SAME owned session/source. It never contains a
 *  private copy of the shared dataset or grants access to another account. */
export interface WidgetDataArchiveBinding { id: string; sourceWidgetId: string; ownerId: string }

// Verified restore can precede the collaboration panel's next load. Feed that
// canonical association into the existing runtime binding lookup immediately.
const verified = shallowRef<{ ownerId: string | null; bindings: Record<string, string> }>({ ownerId: null, bindings: {} })
export function publishOwnedDataSessionBindings(ownerId: string | null, bindings: Record<string, string> = {}) {
  verified.value = { ownerId, bindings: { ...bindings } }
}
export function restoredOwnerDataBindings(ownerId: string | null): Record<string, string> {
  return isCloudMode() && ownerId && verified.value.ownerId === ownerId ? verified.value.bindings : {}
}

function identity(files: readonly WidgetFile[]): string {
  return JSON.stringify(files.filter(file => isDataSourcePath(file.path)).map(file => [file.path, file.code]).sort(([a], [b]) => a!.localeCompare(b!)))
}
function assertSource(source: DataSource, files?: readonly WidgetFile[]) {
  if (files && identity(files) !== identity(versionFiles(source))) throw new Error('Shared widget source changed. Reopen its current shared version; the archive was kept.')
}
const object = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null

async function scope() {
  if (!isCloudMode()) throw new Error('Shared widget archives require the original cloud account.')
  const operation = beginWidgetDataOperation(), ownerId = uid(), client = syncClient()
  const assert = () => {
    operation.assert()
    if (!ownerId || syncClient() !== client) throw new Error('The shared widget account changed.')
  }
  try {
    assert()
    if (!client || await liveUid() !== ownerId) throw new Error('Sign in to verify the shared widget association before archiving or restoring it.')
    assert()
    return { operation, ownerId: ownerId!, client: client!, assert }
  } catch (error) { operation.dispose(); throw error }
}

async function liveSource(context: Awaited<ReturnType<typeof scope>>, widgetId: string): Promise<DataSource> {
  const { data: row, error } = await context.client.from('user_docs').select('data, deleted')
    .eq('user_id', context.ownerId).eq('collection', 'widget').eq('doc_id', widgetId).maybeSingle()
  context.assert()
  const head = object(row?.data)
  if (error || !row || row.deleted || !head) throw new Error('The original shared widget is unavailable. Its archive was kept; no private replacement was created.')
  const pointer = typeof head.activeVersionId === 'string' ? head.activeVersionId : null
  const inline = Array.isArray(head.versions) ? head.versions.map(object).filter((entry): entry is Record<string, unknown> => !!entry) : []
  let version = pointer ? inline.find(entry => entry.id === pointer) : inline.at(-1)
  if (pointer) {
    const child = await context.client.from('user_docs').select('data, deleted')
      .eq('user_id', context.ownerId).eq('collection', 'widget-version').eq('doc_id', widgetChildId(widgetId, pointer)).maybeSingle()
    context.assert()
    if (child.error) throw new Error('The original shared widget source could not be verified. Please retry.')
    if (child.data && !child.data.deleted) version = object(object(child.data.data)?.version) ?? undefined
  }
  if (!version || typeof version.code !== 'string') throw new Error('The original shared widget source is unavailable. Its archive was kept.')
  return { code: version.code, ...(Array.isArray(version.files) ? { files: version.files as WidgetFile[] } : {}) }
}

/** Unknown/unavailable is never interpreted as private. This check precedes
 *  reading a private journal so old pre-share data cannot become an archive. */
export async function captureWidgetDataArchiveBinding(widgetId: string, files?: readonly WidgetFile[]): Promise<WidgetDataArchiveBinding | null> {
  if (!isCloudMode()) return null
  if (widgetId.startsWith('shared-data:')) throw new Error('Shared viewers stay attached to their session. Reopen them from Shared widgets; do not create a private archive.')
  const context = await scope()
  try {
    const sessions = await dataRpc<DataSession[]>(context.client, 'widget_data_sessions_list')
    context.assert()
    if (!Array.isArray(sessions)) throw new Error('Shared widget associations could not be verified. Please retry.')
    if (sessions.some(session => session.widgetId === widgetId && (session.status !== 'owner' || session.ownerId !== context.ownerId))) throw new Error('The shared widget ownership could not be verified.')
    const owned = sessions.filter(session => session.status === 'owner' && session.ownerId === context.ownerId && session.widgetId)
    publishOwnedDataSessionBindings(context.ownerId, Object.fromEntries(owned.map(session => [session.widgetId!, session.id])))
    const session = owned.find(session => session.widgetId === widgetId)
    if (!session) return null
    const binding = { id: session.id, sourceWidgetId: widgetId, ownerId: context.ownerId }
    const info = await dataRpc<DataSessionInfo>(context.client, 'widget_data_info', { p_session: binding.id })
    context.assert()
    if (info.id !== binding.id || info.ownerId !== context.ownerId || info.widgetId !== widgetId) throw new Error('The original shared widget association is unavailable.')
    const source = await liveSource(context, widgetId)
    assertSource(info.source, versionFiles(source)); assertSource(info.source, files)
    context.assert()
    return binding
  } finally { context.operation.dispose() }
}

export async function assertWidgetUsesPrivateData(widgetId: string): Promise<void> {
  if (await captureWidgetDataArchiveBinding(widgetId)) throw new Error('This widget uses shared session data. Archive its session association instead of its private data.')
}

export async function validateWidgetDataArchiveRestore(binding: WidgetDataArchiveBinding, files?: readonly WidgetFile[]): Promise<{ widgetId: string }> {
  const context = await scope()
  try {
    if (!binding || binding.ownerId !== context.ownerId || !binding.id || !binding.sourceWidgetId || binding.sourceWidgetId.startsWith('shared-data:')) throw new Error('This shared widget archive belongs to another account or session.')
    const info = await dataRpc<DataSessionInfo>(context.client, 'widget_data_info', { p_session: binding.id })
    context.assert()
    if (info.id !== binding.id || info.ownerId !== context.ownerId || info.widgetId !== binding.sourceWidgetId) throw new Error('Shared access ended or changed. Its archive was kept; no private replacement was created.')
    const source = await liveSource(context, binding.sourceWidgetId)
    assertSource(info.source, versionFiles(source)); assertSource(info.source, files)
    context.assert()
    const values = restoredOwnerDataBindings(context.ownerId)
    publishOwnedDataSessionBindings(context.ownerId, { ...values, [binding.sourceWidgetId]: binding.id })
    return { widgetId: binding.sourceWidgetId }
  } finally { context.operation.dispose() }
}
