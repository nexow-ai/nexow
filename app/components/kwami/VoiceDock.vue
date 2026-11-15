<script setup lang="ts">
// The talk controls on Kwami's stage: one big Talk/End button with a level ring, plus
// mute and interrupt while a session is live, and the state in words. Push-to-talk
// mode turns the big button into a hold-to-talk button (Space works too while the
// stage has focus — see KwamiBody).
const props = defineProps<{ hint?: string }>()
const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const { voiceSettings } = useKwamiVoiceSettings()

const live = computed(() => voice.state.value.status === 'on')
const pushToTalk = computed(() => voiceSettings.value.mode === 'pushToTalk' && voice.engine.value !== 'browser')
const ring = computed(() => `${Math.round(6 + voice.level.value * 34)}px`)

const phaseText = computed(() => {
  const s = voice.state.value
  if (s.status === 'error' && s.error) return t(`kwami.voice.errors.${s.error}`)
  if (s.status === 'off' && props.hint) return props.hint
  return t(`kwami.voice.phase.${voice.phase.value}`)
})

function onMain() {
  if (pushToTalk.value && live.value) return
  voice.toggle()
}
</script>

<template>
  <div class="pointer-events-none absolute inset-x-0 bottom-0 flex flex-col items-center gap-1.5 pb-3">
    <div class="pointer-events-auto flex items-center gap-2">
      <UTooltip v-if="live" :text="voice.state.value.muted ? t('kwami.voice.unmute') : t('kwami.voice.mute')">
        <UButton
          :icon="voice.state.value.muted ? 'i-lucide-mic-off' : 'i-lucide-mic'"
          :color="voice.state.value.muted ? 'warning' : 'neutral'"
          variant="soft"
          size="sm"
          square
          class="rounded-full"
          :aria-pressed="voice.state.value.muted"
          :aria-label="voice.state.value.muted ? t('kwami.voice.unmute') : t('kwami.voice.mute')"
          @click="voice.setMuted(!voice.state.value.muted)"
        />
      </UTooltip>

      <button
        type="button"
        class="kwami-talk relative grid size-14 place-items-center rounded-full text-white shadow-lg transition-transform active:scale-95 disabled:opacity-60"
        :class="live ? 'bg-error/85 hover:bg-error' : 'bg-primary/85 hover:bg-primary'"
        :style="{ '--kwami-ring': ring }"
        :disabled="voice.state.value.status === 'starting'"
        :aria-label="live ? (pushToTalk ? t('kwami.voice.hold') : t('kwami.voice.end')) : t('kwami.voice.talk')"
        :aria-pressed="live"
        @click="onMain"
        @pointerdown="pushToTalk && live && voice.pressStart()"
        @pointerup="pushToTalk && live && voice.pressEnd()"
        @pointerleave="pushToTalk && live && voice.pressEnd()"
      >
        <span v-if="live" class="kwami-talk-ring" aria-hidden="true" />
        <UIcon
          :name="voice.state.value.status === 'starting' ? 'i-lucide-loader-circle' : live ? (pushToTalk ? 'i-lucide-mic' : 'i-lucide-phone-off') : 'i-lucide-audio-lines'"
          class="relative size-6"
          :class="voice.state.value.status === 'starting' ? 'animate-spin' : ''"
        />
      </button>

    <UButton v-if="voice.state.value.speaking" icon="i-lucide-volume-x" color="neutral" variant="soft" size="xs" square :aria-label="t('kwami.voice.stopSpeech')" :title="t('kwami.voice.stopSpeech')" @click="voice.stopSpeaking()" />
      <UTooltip v-if="live" :text="t('kwami.voice.interrupt')" :kbds="['esc']">
        <UButton
          icon="i-lucide-square"
          color="neutral"
          variant="soft"
          size="sm"
          square
          class="rounded-full"
          :disabled="!voice.state.value.speaking && voice.state.value.turn === 'idle'"
          :aria-label="t('kwami.voice.interrupt')"
          @click="voice.interrupt()"
        />
      </UTooltip>
    </div>
    <p
      class="pointer-events-none flex max-w-[90%] items-center gap-1.5 truncate text-center text-[10px]"
      :class="voice.state.value.status === 'error' ? 'text-error' : live ? 'text-highlighted' : 'text-dimmed'"
      role="status"
    >
      <span v-if="live" class="size-1.5 shrink-0 animate-pulse rounded-full bg-primary" aria-hidden="true" />
      {{ live && pushToTalk && voice.phase.value === 'listening' ? t('kwami.voice.holdHint') : phaseText }}
    </p>
  </div>
</template>

<style scoped>
.kwami-talk-ring {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  box-shadow: 0 0 0 var(--kwami-ring) color-mix(in oklab, var(--ui-primary) 28%, transparent);
  transition: box-shadow 90ms linear;
}
@media (prefers-reduced-motion: reduce) {
  .kwami-talk-ring {
    transition: none;
  }
}
</style>
