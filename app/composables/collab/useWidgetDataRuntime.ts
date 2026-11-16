import { WidgetDataRuntime } from '~/widgets/dataCollab/runtime'
import type { DataSessionInfo } from '~/widgets/dataCollab/contracts'
import { dataRpc } from '~/widgets/dataCollab/contracts'
import type { WidgetFile } from '~/widgets/files'
import { versionFiles } from '~/widgets/files'
import { isDataSourcePath } from '~/widgets/dataCollab/source'
import { mobileDataTransport, mobileTokenOwner, type MobileDataSession } from '~/widgets/dataCollab/mobile'
import type { DurableSharedRuntime } from '~/widgets/dataCollab/durableRuntime'
import { loadSharedWidgetPersistence } from '~/widgets/loadPersistence'
import type { PersistenceSnapshot } from '~/widgets/mobilePersistence/journal'
import { hasNativePersistence } from '~/widgets/mobilePersistence/capability'

export type DataNotice = 'updates' | 'conflict' | 'revoked' | 'code_changed' | 'error'
export function useWidgetDataNotices() { return useState<Record<string, DataNotice>>('nexow-widget-data-notices', () => ({})) }
function sourceKey(files: readonly WidgetFile[]): string {
  return JSON.stringify([...files].filter(file => isDataSourcePath(file.path)).sort((a, b) => a.path.localeCompare(b.path)).map(file => [file.path, file.code]))
}
export function sourceMatches(files: readonly WidgetFile[], info: DataSessionInfo): boolean {
  return sourceKey(files) === sourceKey(versionFiles(info.source))
}
export function useWidgetDataRuntime(widgetId: () => string, files: () => WidgetFile[], mobile?: { session: () => MobileDataSession | null; token: () => string | null; snapshot?: () => DataSessionInfo | null; ownerId?: () => string | null }) {
  const db = useSupabaseClient()
  const auth = useAuth()
  const collab = useWidgetDataCollaboration()
  const notices = useWidgetDataNotices()
  const mobileSession = computed(() => mobile?.session() ?? null)
  const viewerId = computed(() => mobileSession.value
    ? mobileTokenOwner(mobile?.token() ?? null) ?? (hasNativePersistence() ? mobile?.ownerId?.() ?? null : null)
    : auth.userId.value)
  const sessionId = computed(() => mobileSession.value?.id ?? (widgetId().startsWith('shared-data:') ? widgetId().slice('shared-data:'.length) : collab.bindings.value[widgetId()] ?? null))
  let runtime: WidgetDataRuntime | null = null
  let persistence: DurableSharedRuntime | null = null
  const persistenceState = ref<PersistenceSnapshot>({ status: 'pending', message: 'Loading shared data.' })
  let ready: Promise<boolean> | null = null
  let channel: ReturnType<typeof db.channel> | null = null
  let heartbeat: ReturnType<typeof setInterval> | null = null
  let epoch = 0
  let allowed = false
  let revoked = false
  let frameRead = false
  let awaitingApply = false
  let sharedFrame = false
  let paused = false
  function notice(value: DataNotice) { notices.value = { ...notices.value, [widgetId()]: value } }
  function fault(error: Error) {
    if (error.message.includes('code_changed') || error.message.includes('source_changed')) { allowed = false; notice('code_changed') }
    else if (error.message.includes('data_conflict') || (error as { code?: string }).code === '40001') notice('conflict')
    else if (error.message.includes('access_revoked') || error.message.includes('not_authorized') || (error as { code?: string }).code === '42501') { revoked = true; stop(); notice('revoked') }
    else notice('error')
  }
  function disconnect() {
    if (channel) void db.removeChannel(channel); channel = null
    if (heartbeat) clearInterval(heartbeat); heartbeat = null
  }
  function stop() {
    ++epoch; ready = null; allowed = false; runtime?.dispose(); runtime = null
    persistence?.dispose(); persistence = null
    disconnect()
  }
  async function initialize(): Promise<boolean> {
    if (revoked) throw new Error('access_revoked')
    if (!sessionId.value) return false
    if (ready) return ready
    const id = sessionId.value, turn = epoch, owner = viewerId.value
    const source = sourceKey(files())
    if (!owner) throw new Error('access_revoked')
    if (mobileSession.value && (!owner || owner !== mobileSession.value.viewerId)) throw new Error('access_revoked')
    ready = (async () => {
      const client = mobileSession.value ? mobileDataTransport(mobileSession.value, () => mobile?.token() ?? null) : db
      const valid = () => turn === epoch && owner === viewerId.value && sessionId.value === id
      const onFault = (error: Error) => { if (valid()) fault(error) }
      const { DurableSharedRuntime } = await loadSharedWidgetPersistence()
      if (!valid()) throw new Error('access_revoked')
      if (sourceKey(files()) !== source) throw new Error('code_changed')
      const durable = new DurableSharedRuntime({ ownerId: owner, sessionId: id, client, files, valid,
        snapshot: () => mobile?.snapshot?.() ?? null, fault: onFault,
        status: value => { if (valid()) persistenceState.value = value } })
      const instance = new WidgetDataRuntime(client, id, onFault, valid, durable)
      persistence = durable
      const info = await instance.info()
      if (!valid()) { instance.dispose(); durable.dispose(); return false }
      if (!sourceMatches(files(), info)) { instance.dispose(); durable.dispose(); notice('code_changed'); throw new Error('code_changed') }
      runtime = instance; allowed = true
      if (!mobileSession.value) channel = db.channel('widget-data-runtime:' + id + ':' + widgetId() + ':' + turn)
        .on('postgres_changes', { event: '*', schema: 'public', table: 'widget_data_items', filter: 'session_id=eq.' + id }, payload => {
          if (turn !== epoch) return
          const writer = (payload.new as { updated_by?: string }).updated_by
          if (writer !== auth.userId.value && notices.value[widgetId()] !== 'conflict') notice('updates')
        })
        .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'widget_data_members', filter: 'session_id=eq.' + id }, payload => {
          if (turn !== epoch) return
          const member = payload.new as { profile_id?: string; status?: string }
          if (member.profile_id === auth.userId.value && member.status !== 'active') fault(new Error('access_revoked'))
        }).subscribe()
      let checking = false
      const foreignRevision = (value: DataSessionInfo) => JSON.stringify(value.items.filter(item => item.updated_by !== owner).map(item => [item.kind, item.key, item.rev]).sort())
      let observedForeign = foreignRevision(info)
      heartbeat = setInterval(() => {
        if (paused || checking || (typeof document !== 'undefined' && document.hidden)) return
        checking = true
        void durable.sync().catch(() => { if (valid()) notice('error') })
        // Offline native frames have a verified cached association but may have
        // no bearer until refresh. Native owns revalidation; absence is not a
        // server revocation and must not erase their offline working state.
        if (mobileSession.value && !mobileTokenOwner(mobile?.token() ?? null)) { checking = false; return }
        const check = mobileSession.value
          ? dataRpc<DataSessionInfo>(client, 'widget_data_info', { p_session: id }).then(latest => {
            if (turn !== epoch) return
            const next = foreignRevision(latest)
            if (next !== observedForeign && notices.value[widgetId()] !== 'conflict') notice('updates')
            observedForeign = next
          })
          : dataRpc<boolean>(client, 'widget_data_accessible', { p_session: id }).then(ok => { if (!ok && turn === epoch) fault(new Error('access_revoked')) })
        void check.catch(() => { if (turn === epoch && !revoked) notice('error') }).finally(() => { checking = false })
      }, 10000)
      return true
    })().catch(error => {
      if (turn === epoch) { ready = null; fault(error instanceof Error ? error : new Error('access_revoked')) }
      throw error
    })
    return ready
  }
  watch(sessionId, id => { stop(); awaitingApply = !!id && frameRead; const next = { ...notices.value }; delete next[widgetId()]; notices.value = next; if (awaitingApply) notice('updates') })
  watch(viewerId, stop, { flush: 'sync' })
  // The bridge flushes its final debounce before disposing. Ordinary unmounts
  // may finish that save; account changes and revocations still stop at once.
  async function dispose(after?: Promise<unknown>): Promise<void> {
    const turn = epoch, initialized = ready, instance = persistence, queued = runtime?.drain()
    if (after) {
      disconnect()
      await after.catch(() => {})
      if (turn === epoch) stop()
    } else stop()
    // Callers may await teardown before replacing an account/frame fixture.
    // Work is already scoped off; all late rejections are observed here too.
    await Promise.allSettled([initialized, queued, instance?.settled()])
  }
  return {
    sessionId, notices, initialize, dispose,
    setPaused(value: boolean) { paused = value },
    async drain() {
      if (!(await initialize())) return
      const instance = runtime, durable = persistence
      if (!instance || !durable) throw new Error('access_revoked')
      await instance.drain(); await durable.drain()
    },
    persistenceStatus: () => ({ ...persistenceState.value }),
    async checkpoint() {
      if (!(await initialize()) || !persistence) throw new Error('Shared data has not finished loading.')
      await runtime?.drain()
      return persistence.checkpoint()
    },
    async resolvePersistence(choice: 'local' | 'remote') {
      if (!(await initialize()) || !persistence) throw new Error('Shared data has not finished loading.')
      await runtime?.drain()
      const result = await persistence.resolvePersistence(choice)
      const next = { ...notices.value }; delete next[widgetId()]; notices.value = next
      return result
    },
    async retryPersistence(): Promise<void> {
      const id = sessionId.value, owner = viewerId.value, turn = epoch
      if (!id || !owner || (mobileSession.value && owner !== mobileSession.value.viewerId)) throw new Error('access_revoked')
      await runtime?.drain()
      const client = mobileSession.value ? mobileDataTransport(mobileSession.value, () => mobile?.token() ?? null) : db
      // Only a fresh authorized read may clear terminal revocation. Neither a
      // cached membership nor a refreshed token's unverified sub is sufficient.
      const info = await dataRpc<DataSessionInfo>(client, 'widget_data_info', { p_session: id })
      if (turn !== epoch || id !== sessionId.value || owner !== viewerId.value) throw new Error('access_revoked')
      if (!sourceMatches(files(), info)) throw new Error('code_changed')
      stop(); revoked = false; awaitingApply = false; sharedFrame = true
      const next = { ...notices.value }; delete next[widgetId()]; notices.value = next
      if (!(await initialize()) || !persistence) throw new Error('access_revoked')
      await persistence.retryPersistence(info)
    },
    beginFrame() { stop(); frameRead = true; awaitingApply = false; sharedFrame = !!sessionId.value },
    usesSharedFrame: () => sharedFrame,
    isBound: () => !!sessionId.value && !awaitingApply && notices.value[widgetId()] !== 'code_changed',
    isGuest: () => widgetId().startsWith('shared-data:'),
    async state() { if (!(await initialize())) return null; return runtime!.state() },
    async writeState(state: Record<string, unknown>) { if (!(await initialize()) || !allowed) throw new Error('access_revoked'); return runtime!.writeState(state) },
    async store(method: string, key: string, value?: unknown) { if (!(await initialize()) || !allowed) throw new Error('access_revoked'); return runtime!.store(method, key, value) }
  }
}
