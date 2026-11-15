import { startWhenBooted } from '~/utils/bootDeferred'
import { storageModeRef } from '~/sync/mode'
export default defineNuxtPlugin(() => {
  const { userId } = useAuth()
  const collaboration = useWidgetDataCollaboration()
  startWhenBooted(userId, collaboration.start, collaboration.stop)
  watch(storageModeRef(), mode => { if (mode === 'cloud' && userId.value) void collaboration.load() })
  const route = useRoute()
  const account = useAccount()
  watch(() => [route.query.widgetData, userId.value], async ([raw, uid]) => {
    if (typeof raw !== 'string' || !uid) return
    await collaboration.load()
    const session = collaboration.sessions.value.find(s => s.id === raw)
    account.openInboxSection('inbox')
    if (session && session.status !== 'pending') collaboration.viewing.value = session.id
  }, { immediate: true })
})
