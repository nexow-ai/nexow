import { WidgetDataRuntime } from '~/widgets/dataCollab/runtime'
import type { DataSessionInfo } from '~/widgets/dataCollab/contracts'
import { dataRpc } from '~/widgets/dataCollab/contracts'
import type { WidgetFile } from '~/widgets/files'
import { versionFiles } from '~/widgets/files'
import { isDataSourcePath } from '~/widgets/dataCollab/source'
import { mobileDataTransport, mobileTokenOwner, type MobileDataSession } from '~/widgets/dataCollab/mobile'

export type DataNotice = 'updates' | 'conflict' | 'revoked' | 'code_changed' | 'error'
export function useWidgetDataNotices() { return useState<Record<string, DataNotice>>('nexow-widget-data-notices', () => ({})) }
export function sourceMatches(files: readonly WidgetFile[], info: DataSessionInfo): boolean {
  const normalize = (list: readonly WidgetFile[]) => [...list].filter(f => isDataSourcePath(f.path)).sort((a, b) => a.path.localeCompare(b.path)).map(f => [f.path, f.code])
  return JSON.stringify(normalize(files)) === JSON.stringify(normalize(versionFiles(info.source)))
}
export function useWidgetDataRuntime(widgetId: () => string, files: () => WidgetFile[], mobile?: { session: () => MobileDataSession | null; token: () => string | null }) {
  const db = useSupabaseClient()
  const auth = useAuth()
  const collab = useWidgetDataCollaboration()
  const notices = useWidgetDataNotices()
  const mobileSession = computed(() => mobile?.session() ?? null)
  const viewerId = computed(() => mobileSession.value ? mobileTokenOwner(mobile?.token() ?? null) : auth.userId.value)
  const sessionId = computed(() => mobileSession.value?.id ?? (widgetId().startsWith('shared-data:') ? widgetId().slice('shared-data:'.length) : collab.bindings.value[widgetId()] ?? null))
  let runtime: WidgetDataRuntime | null = null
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
    if (error.message.includes('data_conflict') || (error as { code?: string }).code === '40001') notice('conflict')
    else if (error.message.includes('access_revoked') || error.message.includes('not_authorized')) { revoked = true; stop(); notice('revoked') }
    else notice('error')
  }
  function disconnect() {
    if (channel) void db.removeChannel(channel); channel = null
    if (heartbeat) clearInterval(heartbeat); heartbeat = null
  }
  function stop() {
    ++epoch; ready = null; allowed = false; runtime?.dispose(); runtime = null
    disconnect()
  }
  async function initialize(): Promise<boolean> {
    if (revoked) throw new Error('access_revoked')
    if (!sessionId.value) return false
    if (ready) return ready
    const id = sessionId.value, turn = epoch, owner = viewerId.value
    if (mobileSession.value && (!owner || owner !== mobileSession.value.viewerId)) throw new Error('access_revoked')
    ready = (async () => {
      const client = mobileSession.value ? mobileDataTransport(mobileSession.value, () => mobile?.token() ?? null) : db
      const instance = new WidgetDataRuntime(client, id, error => { if (turn === epoch && sessionId.value === id) fault(error) }, () => turn === epoch && owner === viewerId.value)
      const info = await instance.info()
      if (turn !== epoch || sessionId.value !== id) { instance.dispose(); return false }
      if (!sourceMatches(files(), info)) { instance.dispose(); sharedFrame = false; notice('code_changed'); return false }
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
        const check = mobileSession.value
          ? instance.info().then(latest => {
            if (turn !== epoch) return
            const next = foreignRevision(latest)
            if (next !== observedForeign && notices.value[widgetId()] !== 'conflict') notice('updates')
            observedForeign = next
          })
          : dataRpc<boolean>(client, 'widget_data_accessible', { p_session: id }).then(ok => { if (!ok && turn === epoch) fault(new Error('access_revoked')) })
        void check.catch(() => { if (turn === epoch && !revoked) notice('error') }).finally(() => { checking = false })
      }, 10000)
      return true
    })().catch(error => { if (turn === epoch) fault(error instanceof Error ? error : new Error('access_revoked')); throw error })
    return ready
  }
  watch(sessionId, id => { stop(); awaitingApply = !!id && frameRead; const next = { ...notices.value }; delete next[widgetId()]; notices.value = next; if (awaitingApply) notice('updates') })
  watch(viewerId, stop, { flush: 'sync' })
  // The bridge flushes its final debounce before disposing. Ordinary unmounts
  // may finish that save; account changes and revocations still stop at once.
  function dispose(after?: Promise<unknown>) {
    if (!after) { stop(); return }
    disconnect()
    const turn = epoch
    void after.finally(() => { if (turn === epoch) stop() }).catch(() => {})
  }
  return {
    sessionId, notices, initialize, dispose,
    setPaused(value: boolean) { paused = value },
    async drain() { await ready; await runtime?.drain() },
    beginFrame() { stop(); frameRead = true; awaitingApply = false; sharedFrame = !!sessionId.value },
    usesSharedFrame: () => sharedFrame,
    isBound: () => !!sessionId.value && !awaitingApply && notices.value[widgetId()] !== 'code_changed',
    isGuest: () => widgetId().startsWith('shared-data:'),
    async state() { if (!(await initialize())) return null; return runtime!.state() },
    async writeState(state: Record<string, unknown>) { if (!(await initialize()) || !allowed) throw new Error('access_revoked'); return runtime!.writeState(state) },
    async store(method: string, key: string, value?: unknown) { if (!(await initialize()) || !allowed) throw new Error('access_revoked'); return runtime!.store(method, key, value) }
  }
}
