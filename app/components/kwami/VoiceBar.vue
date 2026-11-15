<script setup lang="ts">
// Kwami's voice session, seen from the Chat tab: a slim bar above the composer while
// a session is live — a CSS orb that breathes with the voice (no second WebGL context),
// the state, and mute / interrupt / end, plus a way back to the avatar.
const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const { openKwami } = useKwamiPanel()

const orb = computed(() => ({ transform: `scale(${(1 + voice.level.value * 0.6).toFixed(3)})` }))
</script>

<template>
  <div
    v-if="voice.active.value"
    class="mb-1.5 flex items-center gap-2 rounded-lg bg-primary/8 px-2 py-1.5 ring-1 ring-inset ring-primary/25"
    role="status"
  >
    <span class="relative grid size-6 shrink-0 place-items-center" aria-hidden="true">
      <span class="kwami-orb absolute size-4 rounded-full bg-primary/70" :style="orb" />
      <UIcon name="i-lucide-audio-lines" class="relative size-3 text-white" />
    </span>
    <span class="min-w-0 flex-1 truncate text-xs text-highlighted">
      {{ voice.saying.value && voice.state.value.speaking ? voice.saying.value : voice.heard.value || t(`kwami.voice.phase.${voice.phase.value}`) }}
    </span>
    <UButton
      :icon="voice.state.value.muted ? 'i-lucide-mic-off' : 'i-lucide-mic'"
      :color="voice.state.value.muted ? 'warning' : 'neutral'"
      variant="ghost"
      size="xs"
      square
      :aria-label="voice.state.value.muted ? t('kwami.voice.unmute') : t('kwami.voice.mute')"
      :title="voice.state.value.muted ? t('kwami.voice.unmute') : t('kwami.voice.mute')"
      @click="voice.setMuted(!voice.state.value.muted)"
    />
    <UButton v-if="voice.state.value.speaking" icon="i-lucide-volume-x" color="neutral" variant="soft" size="xs" square :aria-label="t('kwami.voice.stopSpeech')" :title="t('kwami.voice.stopSpeech')" @click="voice.stopSpeaking()" />
    <UButton
      icon="i-lucide-square"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :disabled="!voice.state.value.speaking && voice.state.value.turn === 'idle'"
      :aria-label="t('kwami.voice.interrupt')"
      :title="t('kwami.voice.interrupt')"
      @click="voice.interrupt()"
    />
    <UButton
      icon="i-lucide-orbit"
      color="neutral"
      variant="ghost"
      size="xs"
      square
      :aria-label="t('kwami.voice.openKwami')"
      :title="t('kwami.voice.openKwami')"
      @click="openKwami()"
    />
    <UButton
      icon="i-lucide-phone-off"
      color="error"
      variant="soft"
      size="xs"
      square
      :aria-label="t('kwami.voice.end')"
      :title="t('kwami.voice.end')"
      @click="voice.end()"
    />
  </div>
</template>

<style scoped>
.kwami-orb {
  transition: transform 90ms linear;
  box-shadow: 0 0 10px color-mix(in oklab, var(--ui-primary) 60%, transparent);
}
@media (prefers-reduced-motion: reduce) {
  .kwami-orb {
    transition: none;
  }
}
</style>
