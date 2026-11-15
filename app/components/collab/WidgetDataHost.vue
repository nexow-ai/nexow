<script setup lang="ts">
import type { DataSessionInfo } from '~/widgets/dataCollab/contracts'
const collaboration = useWidgetDataCollaboration()
const friends = useCommunityFriends()
const { t } = useI18n({ useScope: 'global' })
const premium = usePremiumUi()
const rerender = useWidgetRerender()
const notices = useWidgetDataNotices()
const picked = ref<string[]>([])
const info = ref<DataSessionInfo | null>(null)
const viewing = ref<DataSessionInfo | null>(null)
const busy = ref(false)
const loading = ref(false)
const failed = ref(false)
const unsupportedSource = ref(false)
const initialConflict = ref(false)
const requiresCloud = ref(false)
const settings = useSettings()
const confirmEnd = ref(false)
let generation = 0
function setInviteOpen(open: boolean) { if (!open) collaboration.invite.value = null }
function setViewingOpen(open: boolean) { if (!open) collaboration.viewing.value = null }
watch(collaboration.invite, async request => {
  const epoch = ++generation; picked.value = []; info.value = null; failed.value = false; unsupportedSource.value = false; initialConflict.value = false; requiresCloud.value = false
  if (!request) return
  loading.value = true
  try {
    await Promise.all([friends.ensureFriendsLoaded(), collaboration.load()])
    const session = collaboration.sessions.value.find(s => s.status === 'owner' && s.widgetId === request.widgetId)
    if (session) { const data = await collaboration.info(session.id); if (epoch === generation) info.value = data }
  } catch { if (epoch === generation) failed.value = true }
  finally { if (epoch === generation) loading.value = false }
})
watch(collaboration.viewing, async id => {
  const epoch = ++generation; viewing.value = null; failed.value = false
  if (!id) return
  loading.value = true
  try {
    const data = await collaboration.info(id)
    if (epoch === generation) {
      const next = { ...notices.value }; delete next['shared-data:' + id]; notices.value = next
      viewing.value = data
    }
  }
  catch { if (epoch === generation) failed.value = true }
  finally { if (epoch === generation) loading.value = false }
})
async function invite() {
  const request = collaboration.invite.value
  if (!request || !picked.value.length) return
  busy.value = true; failed.value = false; unsupportedSource.value = false; initialConflict.value = false; requiresCloud.value = false
  try {
    const id = await collaboration.create(request.widgetId, request.title, picked.value)
    info.value = await collaboration.info(id); picked.value = []
    // Joining the saved shared snapshot is an explicit owner action.
    rerender.rerender(request.widgetId)
  } catch (error) {
    failed.value = true
    unsupportedSource.value = error instanceof Error && error.message.includes('unshareable_dependencies')
    initialConflict.value = String(error).includes('personal_data_conflict')
    requiresCloud.value = String(error).includes('cloud_storage_required')
    if ((error as { statusCode?: number; status?: number }).statusCode === 402 || (error as { status?: number }).status === 402) premium.promptUpgrade()
  } finally { busy.value = false }
}
async function revoke(id: string) {
  if (!info.value) return
  busy.value = true; failed.value = false
  try { await collaboration.command(info.value.id, 'revoke', id); info.value = await collaboration.info(info.value.id) }
  catch { failed.value = true } finally { busy.value = false }
}
async function end() {
  if (!info.value) return
  busy.value = true; failed.value = false
  try { await collaboration.command(info.value.id, 'end'); info.value = null; collaboration.invite.value = null }
  catch { failed.value = true } finally { busy.value = false }
}
const dashboards = useDashboards()
function openBackup() {
  const backup = collaboration.conflictBackup.value
  if (!backup) return
  dashboards.setActiveWorkspace(backup.workspaceId)
  dashboards.focusWidget(backup.screenId, backup.widgetId)
  collaboration.conflictBackup.value = null
}
function setBackupOpen(open: boolean) { if (!open) collaboration.conflictBackup.value = null }
function openStorageSettings() {
  collaboration.invite.value = null
  settings.openSettings('security')
}
</script>
<template>
  <UiModal :open="!!collaboration.invite.value" @update:open="setInviteOpen">
    <template #content>
      <section class="flex max-h-[85dvh] flex-col gap-3 overflow-y-auto p-5">
        <h2 class="text-lg font-medium">{{ t('widget.dataCollab.inviteTitle') }} · {{ collaboration.invite.value?.title }}</h2>
        <p class="text-sm text-muted">{{ t('widget.dataCollab.permission') }}</p>
        <p class="text-xs text-muted">{{ t('widget.dataCollab.snapshot') }}</p>
        <p v-if="loading" role="status">{{ t('widget.dataCollab.loading') }}</p>
        <p v-if="failed" role="alert" class="text-sm text-error">{{ t(requiresCloud ? 'widget.dataCollab.requiresCloud' : initialConflict ? 'widget.dataCollab.initialConflict' : unsupportedSource ? 'widget.dataCollab.unsupportedSource' : 'widget.dataCollab.failed') }}</p>
        <button v-if="requiresCloud" type="button" class="self-start rounded border border-default px-3 py-2 text-sm text-primary" @click="openStorageSettings">{{ t('widget.dataCollab.storageSettings') }}</button>
        <div v-if="info" class="flex flex-col gap-2">
          <div v-for="member in info.members" :key="member.id" class="flex items-center gap-2 text-sm">
            <span class="min-w-0 flex-1 truncate">{{ member.name }}</span><span class="text-xs text-muted">{{ t('widget.dataCollab.status.' + member.status) }}</span>
            <button v-if="member.status === 'active' || member.status === 'pending'" type="button" class="rounded px-2 py-1 text-error" :disabled="busy" @click="revoke(member.id)">{{ t('widget.dataCollab.revoke') }}</button>
          </div>
        </div>
        <div class="flex max-h-56 flex-col gap-1 overflow-y-auto">
          <label v-for="friend in friends.friends.value.filter(f => !info?.members.some(m => m.id === f.id && ['active', 'pending'].includes(m.status)))" :key="friend.id" class="flex items-center gap-2 rounded p-2 hover:bg-elevated">
            <input v-model="picked" type="checkbox" :value="friend.id"><span class="truncate text-sm">{{ friend.display_name || friend.username }}</span>
          </label>
        </div>
        <p v-if="!loading && !friends.friends.value.length" class="text-sm text-muted">{{ t('widget.dataCollab.noFriends') }}</p>
        <div class="flex flex-wrap justify-end gap-2">
          <button v-if="info" type="button" class="rounded border border-error/40 px-3 py-2 text-sm text-error" :disabled="busy" @click="confirmEnd = true">{{ t('widget.dataCollab.end') }}</button>
          <button type="button" class="rounded border border-default px-3 py-2 text-sm" @click="collaboration.invite.value = null">{{ t('widget.dataCollab.close') }}</button>
          <button type="button" class="rounded bg-primary px-3 py-2 text-sm text-inverted" :disabled="busy || loading || !picked.length" @click="invite">{{ t('widget.dataCollab.invite') }}</button>
        </div>
      </section>
    </template>
  </UiModal>
  <UiModal :open="!!collaboration.viewing.value" fullscreen @update:open="setViewingOpen">
    <template #content>
      <section class="flex h-[100dvh] flex-col bg-default">
        <header class="flex shrink-0 items-center justify-between gap-3 border-b border-default p-3"><h2 class="min-w-0 truncate">{{ viewing?.title || t('widget.dataCollab.sharedWidgets') }}</h2><button type="button" class="rounded border border-default px-3 py-1" @click="collaboration.viewing.value = null">{{ t('widget.dataCollab.close') }}</button></header>
        <p v-if="loading" role="status" class="p-4">{{ t('widget.dataCollab.loading') }}</p>
        <p v-else-if="failed" role="alert" class="p-4 text-error">{{ t('widget.dataCollab.failed') }}</p>
        <div v-else-if="viewing" class="min-h-0 flex-1"><WidgetsRuntime :key="viewing.id" :widget-id="'shared-data:' + viewing.id" :code="viewing.source.code" :files="viewing.source.files" :title="viewing.title" stats="off" /></div>
      </section>
    </template>
  </UiModal>
  <UiConfirmModal :open="confirmEnd" :title="t('widget.dataCollab.end')" :description="t('widget.dataCollab.endBody')" :confirm-label="t('widget.dataCollab.end')" @update:open="confirmEnd = $event" @confirm="end" />
  <UiModal :open="!!collaboration.conflictBackup.value" @update:open="setBackupOpen">
    <template #content>
      <section class="flex flex-col gap-3 p-5">
        <h2 class="text-lg font-medium">{{ t('widget.dataCollab.backupTitle') }}</h2>
        <p role="status" class="text-sm text-muted">{{ t('widget.dataCollab.backupBody') }}</p>
        <div class="flex justify-end gap-2"><button type="button" class="rounded border border-default px-3 py-2 text-sm" @click="collaboration.conflictBackup.value = null">{{ t('widget.dataCollab.close') }}</button><button type="button" class="rounded bg-primary px-3 py-2 text-sm text-inverted" @click="openBackup">{{ t('widget.dataCollab.openBackup') }}</button></div>
      </section>
    </template>
  </UiModal>
</template>
