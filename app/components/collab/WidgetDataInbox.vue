<script setup lang="ts">
const collaboration = useWidgetDataCollaboration()
const { t } = useI18n({ useScope: 'global' })
const busy = ref<string | null>(null)
const error = ref(false)
onMounted(() => { void collaboration.load() })
async function act(id: string, action: 'accept' | 'leave') {
  busy.value = id; error.value = false
  try { await collaboration.command(id, action) } catch { error.value = true } finally { busy.value = null }
}
</script>
<template>
  <section class="flex flex-col gap-2 rounded-xl border border-default p-3">
    <div class="flex items-center justify-between gap-2">
      <h3 class="text-sm font-medium">{{ t('widget.dataCollab.sharedWidgets') }}</h3>
      <button type="button" class="rounded p-1 text-xs text-primary" @click="collaboration.load">{{ t('widget.dataCollab.refresh') }}</button>
    </div>
    <p v-if="collaboration.loading.value" class="text-xs text-muted">{{ t('widget.dataCollab.loading') }}</p>
    <p v-else-if="collaboration.error.value || error" role="alert" class="text-xs text-error">{{ t('widget.dataCollab.failed') }}</p>
    <p v-else-if="!collaboration.sessions.value.length" class="text-xs text-muted">{{ t('widget.dataCollab.noInvites') }}</p>
    <div v-for="session in collaboration.sessions.value" :key="session.id" class="flex flex-wrap items-center gap-2 rounded-lg border border-default p-2 text-xs">
      <div class="min-w-0 flex-1"><p class="truncate font-medium">{{ session.title }}</p><p class="truncate text-muted">{{ session.ownerName }}</p></div>
      <button v-if="session.status === 'pending'" type="button" class="rounded bg-primary px-2 py-1 text-inverted" :disabled="busy === session.id" @click="act(session.id, 'accept')">{{ t('widget.dataCollab.accept') }}</button>
      <button v-else type="button" class="rounded border border-default px-2 py-1" @click="collaboration.viewing.value = session.id">{{ t('widget.dataCollab.open') }}</button>
      <button v-if="session.status !== 'owner'" type="button" class="rounded px-2 py-1 text-muted" :disabled="busy === session.id" @click="act(session.id, 'leave')">{{ t(session.status === 'pending' ? 'widget.dataCollab.decline' : 'widget.dataCollab.leave') }}</button>
    </div>
  </section>
</template>
