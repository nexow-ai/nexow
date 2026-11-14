<script setup lang="ts">
// The handset's navigation chin: Android's Back / Home / Recents in the middle,
// the inbox (phones with a number) on the left, every other tool behind the menu
// on the right. Buttons only emit; PhoneEmbed speaks to the device.
import { computed } from 'vue'

const props = defineProps<{
  /** The stream is up: the device can take input. */
  live: boolean
  muted: boolean
  hasNumber: boolean
  unread: number
  canUpload: boolean
  fullscreen: boolean
}>()

const emit = defineEmits<{
  back: []
  home: []
  recents: []
  rotate: []
  volumeUp: []
  volumeDown: []
  mute: [muted: boolean]
  screenshot: []
  paste: []
  type: []
  upload: []
  fullscreen: []
  inbox: []
  powerOff: []
  restart: []
}>()

const { t } = useI18n({ useScope: 'global' })

const tools = computed(() => [
  [
    { label: t('phones.controls.rotate'), icon: 'i-lucide-rotate-cw', disabled: !props.live, onSelect: () => emit('rotate') },
    { label: t('phones.controls.volumeUp'), icon: 'i-lucide-volume-2', disabled: !props.live, onSelect: (e: Event) => { e.preventDefault(); emit('volumeUp') } },
    { label: t('phones.controls.volumeDown'), icon: 'i-lucide-volume-1', disabled: !props.live, onSelect: (e: Event) => { e.preventDefault(); emit('volumeDown') } },
    {
      label: props.muted ? t('phones.controls.unmute') : t('phones.controls.mute'),
      icon: props.muted ? 'i-lucide-volume-x' : 'i-lucide-volume',
      disabled: !props.live,
      onSelect: () => emit('mute', !props.muted)
    }
  ],
  [
    { label: t('phones.controls.screenshot'), icon: 'i-lucide-camera', disabled: !props.live, onSelect: () => emit('screenshot') },
    { label: t('phones.controls.paste'), icon: 'i-lucide-clipboard-paste', disabled: !props.live, onSelect: () => emit('paste') },
    { label: t('phones.controls.type'), icon: 'i-lucide-keyboard', disabled: !props.live, onSelect: () => emit('type') },
    { label: t('phones.controls.upload'), icon: 'i-lucide-upload', disabled: !props.live || !props.canUpload, onSelect: () => emit('upload') },
    {
      label: props.fullscreen ? t('phones.controls.exitFullscreen') : t('phones.controls.fullscreen'),
      icon: props.fullscreen ? 'i-lucide-minimize' : 'i-lucide-maximize',
      onSelect: () => emit('fullscreen')
    }
  ],
  [
    { label: t('phones.controls.restart'), icon: 'i-lucide-refresh-cw', onSelect: () => emit('restart') },
    { label: t('phones.controls.powerOff'), icon: 'i-lucide-power', color: 'error' as const, onSelect: () => emit('powerOff') }
  ]
])
</script>

<template>
  <div class="phone-chin flex h-full items-center justify-between px-1.5" data-phone-chin>
    <div class="flex w-9 justify-start">
      <button
        v-if="hasNumber"
        type="button"
        class="phone-chin-btn relative"
        :aria-label="t('phones.controls.inbox')"
        :title="t('phones.controls.inbox')"
        @click="emit('inbox')"
      >
        <UIcon name="i-lucide-message-square" class="size-4" />
        <span
          v-if="unread > 0"
          class="absolute -right-0.5 -top-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-(--ui-primary) px-1 text-[9px] font-semibold leading-none text-white"
        >{{ unread > 9 ? '9+' : unread }}</span>
      </button>
    </div>

    <div class="flex items-center gap-3">
      <button type="button" class="phone-chin-btn" :disabled="!live" :aria-label="t('phones.controls.back')" :title="t('phones.controls.back')" @click="emit('back')">
        <UIcon name="i-lucide-play" class="size-3.5 rotate-180" />
      </button>
      <button type="button" class="phone-chin-btn" :disabled="!live" :aria-label="t('phones.controls.home')" :title="t('phones.controls.home')" @click="emit('home')">
        <UIcon name="i-lucide-circle" class="size-4" />
      </button>
      <button type="button" class="phone-chin-btn" :disabled="!live" :aria-label="t('phones.controls.recents')" :title="t('phones.controls.recents')" @click="emit('recents')">
        <UIcon name="i-lucide-square" class="size-3.5" />
      </button>
    </div>

    <div class="flex w-9 justify-end">
      <UDropdownMenu :items="tools" :content="{ align: 'end', side: 'top' }" :ui="{ content: 'w-52' }">
        <button type="button" class="phone-chin-btn" :aria-label="t('phones.controls.more')" :title="t('phones.controls.more')">
          <UIcon name="i-lucide-ellipsis-vertical" class="size-4" />
        </button>
      </UDropdownMenu>
    </div>
  </div>
</template>

<style scoped>
.phone-chin-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 2rem;
  height: 2rem;
  border-radius: 9999px;
  color: rgb(255 255 255 / 0.8);
  transition: background-color 120ms, color 120ms;
}
.phone-chin-btn:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.12);
  color: #fff;
}
.phone-chin-btn:active:not(:disabled) {
  background: rgb(255 255 255 / 0.2);
}
.phone-chin-btn:disabled {
  opacity: 0.35;
  cursor: default;
}
@media (pointer: coarse) {
  .phone-chin-btn {
    width: 2.5rem;
    height: 2.5rem;
  }
}
</style>
