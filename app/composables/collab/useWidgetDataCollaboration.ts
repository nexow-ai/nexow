import type { RealtimeChannel } from '@supabase/supabase-js'
import type { DataEndSnapshot, DataSession, DataSessionInfo } from '~/widgets/dataCollab/contracts'
import { dataRpc } from '~/widgets/dataCollab/contracts'
import { getWidgetRecord, getWidgetState, listWidgetData } from '~/widgets/db'
import { versionFiles } from '~/widgets/files'
import { dataSourceOf, isDataSourcePath } from '~/widgets/dataCollab/source'
import { drainWidgetData } from '~/widgets/dataCollab/persistence'
import { saveDataConflictBackup } from '~/widgets/dataCollab/saveBackup'
import { flushWidgetOutbox } from '~/sync/outbox'
import { storageMode, storageModeRef } from '~/sync/mode'
import { uid as persistenceUid, syncClient } from '~/sync/session'
import { applyRemoteRows } from '~/sync/replicator'
import { COLLAB_WORKSPACE_ID } from '~/composables/widgets/useDashboards'
import { publishOwnedDataSessionBindings, restoredOwnerDataBindings } from '~/widgets/dataCollab/archiveBinding'

let channel: RealtimeChannel | null = null
let loadEpoch = 0
export function useWidgetDataCollaboration() {
  const db = useSupabaseClient()
  const notices = useState<Record<string, string>>('nexow-widget-data-notices', () => ({}))
  const auth = useAuth()
  const rerender = useWidgetRerender()
  const nuxt = useNuxtApp()
  const { t } = nuxt.$i18n as { t: (key: string, named?: Record<string, unknown>) => string }
  const persistenceEpoch = useState('nexow-widget-data-persistence-epoch', () => 0)
  function capturePersistence() {
    const owner = auth.userId.value, mode = storageMode(), epoch = persistenceEpoch.value
    const cacheOwner = persistenceUid(), client = syncClient()
    const assertAccount = () => {
      if (!owner || owner !== auth.userId.value) throw new Error('Account changed')
      if (mode !== storageMode() || epoch !== persistenceEpoch.value) throw new Error('Storage mode changed')
      if (mode === 'cloud' && (cacheOwner !== owner || persistenceUid() !== cacheOwner || syncClient() !== client)) throw new Error('Persistence account changed')
    }
    assertAccount()
    return { owner, mode, assertAccount }
  }
  const sessions = useState<DataSession[]>('nexow-widget-data-sessions', () => [])
  const loadedFor = useState<string | null>('nexow-widget-data-owner', () => null)
  const loading = useState('nexow-widget-data-loading', () => false)
  const error = useState<string | null>('nexow-widget-data-error', () => null)
  const invite = useState<{ widgetId: string; title: string } | null>('nexow-widget-data-invite', () => null)
  const viewing = useState<string | null>('nexow-widget-data-viewing', () => null)
  const ownerBindings = useState<Record<string, string>>('nexow-widget-data-bindings', () => ({}))
  // A local copy may have the same ID as a cloud widget. Only explicit shared
  // viewers may use that cloud session while this device stores widgets locally.
  const bindings = computed<Record<string, string>>(() => storageModeRef().value === 'cloud'
    ? { ...ownerBindings.value, ...restoredOwnerDataBindings(auth.userId.value) } : {})
  watch([auth.userId, storageModeRef()], () => { ++persistenceEpoch.value; ownerBindings.value = {}; publishOwnedDataSessionBindings(null) }, { flush: 'sync' })
  const conflictBackup = useState<{ widgetId: string; screenId: string; workspaceId: string; title: string } | null>('nexow-widget-data-backup', () => null)
  async function load() {
    const uid = auth.userId.value
    const mode = storageMode(), scope = persistenceEpoch.value
    const epoch = ++loadEpoch
    // Account changes already close dialogs synchronously in stop(). A first
    // load opened by the invite dialog must not close that very dialog.
    if (loadedFor.value !== uid) { sessions.value = []; ownerBindings.value = {}; notices.value = {} }
    loadedFor.value = uid
    if (!uid) return
    loading.value = true; error.value = null
    try {
      const rows = await dataRpc<DataSession[]>(db, 'widget_data_sessions_list')
      if (epoch !== loadEpoch || auth.userId.value !== uid || scope !== persistenceEpoch.value || mode !== storageMode()) return
      sessions.value = Array.isArray(rows) ? rows : []
      ownerBindings.value = mode === 'cloud' ? Object.fromEntries(sessions.value.filter(s => s.status === 'owner' && s.widgetId).map(s => [s.widgetId!, s.id])) : {}
      publishOwnedDataSessionBindings(mode === 'cloud' ? uid : null, ownerBindings.value)
    } catch { if (epoch === loadEpoch) error.value = 'Could not load shared widgets' }
    finally { if (epoch === loadEpoch) loading.value = false }
  }
  function stop() {
    ++loadEpoch
    if (channel) void db.removeChannel(channel)
    channel = null; sessions.value = []; ownerBindings.value = {}; loadedFor.value = null
    publishOwnedDataSessionBindings(null)
    viewing.value = null; invite.value = null; conflictBackup.value = null; notices.value = {}; loading.value = false; error.value = null
  }
  // Deferred boot starts the subscription later; clear the previous account's
  // metadata synchronously, before that idle task or any old request completes.
  watch(auth.userId, (uid, previous) => { if (uid !== previous) stop() }, { flush: 'sync' })
  function start() {
    stop(); void load()
    const uid = auth.userId.value
    if (!uid) return
    channel = db.channel('widget-data-invitations:' + uid).on('postgres_changes', { event: '*', schema: 'public', table: 'widget_data_members', filter: 'profile_id=eq.' + uid }, () => { void load() }).subscribe()
  }
  async function info(id: string) { return dataRpc<DataSessionInfo>(db, 'widget_data_info', { p_session: id }) }
  async function command(id: string, operation: 'accept' | 'leave' | 'revoke' | 'end', profileId?: string) {
    const { owner, mode, assertAccount } = capturePersistence()
    if (operation === 'end') {
      if (!sessions.value.some(session => session.id === id && session.status === 'owner')) { await load(); assertAccount() }
      const widgetId = sessions.value.find(session => session.id === id && session.status === 'owner')?.widgetId
      let sourceMatches = mode === 'cloud'
      if (widgetId) {
        await drainWidgetData(widgetId); assertAccount()
        if (mode === 'cloud') { const synced = await flushWidgetOutbox(widgetId, owner); assertAccount(); if (!synced) throw new Error('Personal widget data could not sync') }
        const record = await getWidgetRecord(widgetId); assertAccount()
        const version = record?.versions.find(v => v.id === record.activeVersionId)
        try {
          const frozen = await info(id); assertAccount()
          sourceMatches = mode === 'cloud' && !!version && JSON.stringify(versionFiles(version).filter(file => isDataSourcePath(file.path))) === JSON.stringify(versionFiles(frozen.source))
        } catch (error) {
          assertAccount()
          // End is idempotent for its owner; an already closed session's info
          // remains inaccessible through the ordinary participant read API.
          if (!(error instanceof Error) || !error.message.includes('access_revoked')) throw error
          sourceMatches = false
        }
      }
      const snapshot = await dataRpc<DataEndSnapshot>(db, 'widget_data_end', { p_session: id, p_source_matches: sourceMatches }); assertAccount()
      if (snapshot.ownerId !== owner) throw new Error('Account changed')
      if (snapshot.personalApplied && mode === 'cloud') {
        // Server CAS already committed these docs. Never enqueue a second LWW
        // replacement over a mobile/tab write arriving after that transaction.
        applyRemoteRows(snapshot.personalDocs)
      } else {
        const backupId = await saveDataConflictBackup(snapshot, assertAccount); assertAccount()
        const destination = await nuxt.runWithContext(() => {
          const dashboards = useDashboards()
          const workspace = dashboards.workspaces.value.find(ws => ws.id !== COLLAB_WORKSPACE_ID && ws.dashboards.some(screen => screen.widgets.some(widget => widget.id === snapshot.widgetId)))
            ?? dashboards.workspaces.value.find(ws => ws.id !== COLLAB_WORKSPACE_ID)
          if (!workspace) throw new Error('No personal workspace available')
          dashboards.setActiveWorkspace(workspace.id)
          return { dashboards, workspaceId: workspace.id }
        })
        assertAccount()
        const title = t('widget.dataCollab.backupName', { title: snapshot.title })
        const screenId = await destination.dashboards.createScreenWithWidgets(title, [{ title, existingWidgetId: backupId }]); assertAccount()
        if (!screenId) throw new Error('Could not place shared data backup')
        conflictBackup.value = { widgetId: backupId, screenId, workspaceId: destination.workspaceId, title }
      }
      await load(); assertAccount()
      if (snapshot.widgetId) rerender.rerender(snapshot.widgetId)
    } else { await dataRpc(db, 'widget_data_command', { p_session: id, p_op: operation, p_profile: profileId ?? null }); assertAccount() }
    if (operation !== 'end') { await load(); assertAccount() }
    if ((operation === 'leave' || operation === 'end') && viewing.value === id) viewing.value = null
  }
  async function create(widgetId: string, title: string, profiles: string[]) {
    if (storageMode() !== 'cloud') throw new Error('cloud_storage_required')
    const { owner, mode, assertAccount } = capturePersistence()
    const record = await getWidgetRecord(widgetId)
    assertAccount()
    const version = record?.versions.find(v => v.id === record.activeVersionId) ?? record?.versions.at(-1)
    if (!version?.code) throw new Error('Build this widget before inviting friends')
    if (mode === 'cloud') {
      const synced = await flushWidgetOutbox(widgetId, owner)
      assertAccount()
      if (!synced) throw new Error('Personal widget data could not sync')
    }
    const state = await getWidgetState(widgetId)
    assertAccount()
    const store = await listWidgetData(widgetId)
    assertAccount()
    const items = [
      ...Object.entries(state ?? {}).map(([key, value]) => ({ kind: 'state', key, value })),
      ...store.map(item => ({ kind: 'store', key: item.key, value: item.value }))
    ]
    const result = await $fetch<{ id: string }>('/api/widgets/data-collab', { method: 'POST', body: { widgetId, title, profiles, source: dataSourceOf(version), items } })
    assertAccount()
    await load()
    assertAccount()
    return result.id
  }
  return { sessions, loading, error, invite, viewing, bindings, conflictBackup, load, start, stop, info, command, create }
}
