<script setup lang="ts">
// "Go live" for a room's owner: what to share (screen / camera / mic), whether to record,
// then the button. LiveKit loads while the dialog is open, so the click goes STRAIGHT to
// the screen picker — getDisplayMedia needs the click's user activation, and a slow import
// in between would cost it (see useRoomLive's header).
import { useRoomLive } from '~/composables/community/useRoomLive'

const open = defineModel<boolean>('open', { default: false })
const props = defineProps<{ roomId: string; roomTitle: string }>()

const { t } = useI18n({ useScope: 'global' })
const live = useRoomLive()

const screen = ref(true)
const camera = ref(true)
const mic = ref(true)
const record = ref(false)
const ready = ref(false)
const loadFailed = ref(false)

// Only browsers that can share a screen offer it (phones can't: camera only).
const canShareScreen = import.meta.client && typeof navigator !== 'undefined'
  && typeof navigator.mediaDevices?.getDisplayMedia === 'function'
const canRecord = import.meta.client && typeof MediaRecorder !== 'undefined'

watch(open, (isOpen) => {
  if (!isOpen) return
  if (!canShareScreen) screen.value = false
  if (!canRecord) record.value = false
  ready.value = false
  loadFailed.value = false
  live.prepare().then(() => { ready.value = true }, () => { loadFailed.value = true })
}, { immediate: true })

const hasSource = computed(() => screen.value || camera.value)

function onGoLive(): void {
  if (!ready.value || !hasSource.value) return
  // No await before this call: the screen picker inside it needs the click.
  void live.goLive({ roomId: props.roomId, screen: screen.value, camera: camera.value, mic: mic.value, record: record.value })
  open.value = false
}

const rows = computed(() => [
  { key: 'screen', model: screen, icon: 'i-lucide-monitor-up', label: t('community.chat.live.setup.screen'), hint: t('community.chat.live.setup.screenHint'), disabled: !canShareScreen },
  { key: 'camera', model: camera, icon: 'i-lucide-video', label: t('community.chat.live.setup.camera'), hint: t('community.chat.live.setup.cameraHint'), disabled: false },
  { key: 'mic', model: mic, icon: 'i-lucide-mic', label: t('community.chat.live.setup.mic'), hint: t('community.chat.live.setup.micHint'), disabled: false },
  { key: 'record', model: record, icon: 'i-lucide-circle-dot', label: t('community.chat.live.setup.record'), hint: t('community.chat.live.setup.recordHint'), disabled: !canRecord }
])
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="t('community.chat.live.setup.title', { room: roomTitle })"
    :description="t('community.chat.live.setup.description')"
    :ui="{ content: 'max-w-md' }"
  >
    <template #body>
      <div class="flex flex-col gap-1" data-testid="room-live-setup">
        <label
          v-for="row in rows"
          :key="row.key"
          class="flex cursor-pointer items-center gap-3 rounded-lg px-2 py-2 hover:bg-elevated/60"
          :class="{ 'cursor-not-allowed opacity-50': row.disabled }"
        >
          <span class="flex size-8 shrink-0 items-center justify-center rounded-full bg-elevated">
            <UIcon :name="row.icon" class="size-4" :class="row.key === 'record' ? 'text-red-500' : 'text-primary'" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="block text-sm font-medium text-highlighted">{{ row.label }}</span>
            <span class="block text-xs text-muted">{{ row.hint }}</span>
          </span>
          <USwitch v-model="row.model.value" :disabled="row.disabled" :data-testid="`room-live-${row.key}`" />
        </label>
        <p v-if="!hasSource" class="px-2 text-xs text-warning">{{ t('community.chat.live.setup.needSource') }}</p>
        <p v-if="loadFailed" class="px-2 text-xs text-error">{{ t('community.chat.live.errors.unsupported') }}</p>
      </div>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton color="neutral" variant="ghost" @click="open = false">{{ t('community.chat.live.setup.cancel') }}</UButton>
        <UButton
          color="error"
          icon="i-lucide-radio"
          :loading="!ready && !loadFailed"
          :disabled="!ready || !hasSource"
          data-testid="room-live-start"
          @click="onGoLive"
        >
          {{ t('community.chat.live.setup.start') }}
        </UButton>
      </div>
    </template>
  </UiModal>
</template>
