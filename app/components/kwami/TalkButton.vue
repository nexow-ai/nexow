<script setup lang="ts">
// Start (or end) a spoken conversation with the Copilot from the chat composer — the
// same session the Kwami tab drives. Next to dictation, which only types for you.
const { t } = useI18n({ useScope: 'global' })
const voice = useKwamiVoice()
const label = computed(() => (voice.active.value ? t('kwami.voice.end') : t('kwami.voice.talkToCopilot')))
</script>

<template>
  <UTooltip :text="label">
    <UButton
      :icon="voice.state.value.status === 'starting' ? 'i-lucide-loader-circle' : voice.active.value ? 'i-lucide-phone-off' : 'i-lucide-audio-lines'"
      :color="voice.active.value ? 'error' : 'neutral'"
      :variant="voice.active.value ? 'soft' : 'ghost'"
      size="xs"
      square
      :loading="voice.state.value.status === 'starting'"
      :aria-label="label"
      :aria-pressed="voice.active.value"
      @click="voice.toggle()"
    />
  </UTooltip>
</template>
