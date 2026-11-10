<script setup lang="ts">
// Live captions over Kwami's stage: what it hears (your words as they are transcribed)
// and the line it is saying. The full exchange is the Copilot thread itself — this is
// only the moment, like subtitles.
const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()

const showHeard = computed(() => !!voice.heard.value && ['hearing', 'transcribing', 'thinking'].includes(voice.phase.value))
const showSaying = computed(() => !!voice.saying.value && voice.state.value.speaking)
</script>

<template>
  <div v-if="voice.active.value" class="pointer-events-none absolute inset-x-3 top-3 flex flex-col items-center gap-1.5" aria-live="polite">
    <p
      v-if="showHeard"
      class="max-w-full truncate rounded-full bg-black/55 px-3 py-1 text-[11px] text-white/80 ring-1 ring-white/10 backdrop-blur"
    >
      <UIcon name="i-lucide-mic" class="mr-1 inline size-3 align-[-2px] text-primary" />{{ voice.heard.value }}
    </p>
    <p
      v-if="showSaying"
      class="line-clamp-3 max-w-full rounded-lg bg-black/55 px-3 py-1.5 text-center text-xs text-white ring-1 ring-white/10 backdrop-blur"
    >
      {{ voice.saying.value }}
    </p>
    <span
      v-if="voice.state.value.queued"
      class="rounded-full bg-warning/20 px-2 py-0.5 text-[10px] font-medium text-warning ring-1 ring-warning/30"
    >{{ t('kwami.voice.queued') }}</span>
  </div>
</template>
