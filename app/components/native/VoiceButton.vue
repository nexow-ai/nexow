<script setup lang="ts">
// A mic button for any text composer. Renders NOTHING when the browser has no
// speech recognition — a dictation button that does nothing when tapped is worse
// than an absent one, and on a phone the composer's toolbar has no room to spare
// for a disabled control.
//
// The host owns the text: this emits each settled phrase and lets the composer
// decide where it lands (append to a draft, replace a selection, …). Interim
// words are exposed too, for hosts that want the live "…" preview.

const props = withDefaults(
  defineProps<{
    /** Greyed out while the host is busy (a turn is running). */
    disabled?: boolean
    /** Match the surrounding toolbar's icon scale. */
    size?: 'xs' | 'sm'
  }>(),
  { disabled: false, size: 'xs' }
)

const emit = defineEmits<{
  /** One settled phrase. Several arrive over a single utterance. */
  text: [text: string]
  /** The engine's live guess, or '' when it settles. For an inline preview. */
  interim: [text: string]
  listening: [value: boolean]
}>()

const { t } = useI18n({ useScope: 'global' })
const { voiceSupported, listening, interim, voiceError, toggleListening, stopListening } = useVoiceInput()

watch(interim, v => emit('interim', v))
watch(listening, v => emit('listening', v))

// A composer that goes busy mid-dictation (the user hit send by voice) must not
// leave the mic open — the engine would keep transcribing into nothing.
watch(() => props.disabled, (off) => { if (off && listening.value) stopListening() })

const label = computed(() =>
  listening.value ? t('native.voice.stop') : t('native.voice.start')
)

const title = computed(() => {
  if (voiceError.value === 'denied') return t('native.voice.denied')
  if (voiceError.value === 'network') return t('native.voice.network')
  return label.value
})

function onClick() {
  toggleListening((phrase) => { if (phrase) emit('text', phrase) })
}
</script>

<template>
  <UTooltip v-if="voiceSupported" :text="title" :delay-duration="200">
    <button
      type="button"
      class="voice-btn"
      :class="[size === 'sm' ? 'voice-btn--sm' : '', listening ? 'voice-btn--on' : '']"
      :disabled="disabled"
      :aria-pressed="listening"
      :aria-label="label"
      @click="onClick"
    >
      <UIcon :name="voiceError === 'denied' ? 'i-lucide-mic-off' : 'i-lucide-mic'" :class="size === 'sm' ? 'size-4' : 'size-3.5'" />
      <span v-if="listening" class="voice-pulse" aria-hidden="true" />
    </button>
  </UTooltip>
</template>

<style scoped>
.voice-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border-radius: 9999px;
  padding: 0.3rem;
  color: var(--ui-text-muted);
  transition: color 0.15s, background-color 0.15s;
}

.voice-btn:hover:not(:disabled) {
  background-color: var(--ui-bg-elevated);
  color: var(--ui-text-highlighted);
}

.voice-btn:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.voice-btn--sm {
  padding: 0.375rem;
}

.voice-btn--on {
  color: var(--ui-error);
}

/* The "I am listening" tell. A mic icon alone reads as a button, not a state —
   and dictation running unnoticed is a privacy problem, not just a UI one. */
.voice-pulse {
  position: absolute;
  inset: 0;
  border-radius: 9999px;
  border: 1px solid var(--ui-error);
  animation: voice-pulse 1.4s ease-out infinite;
}

@keyframes voice-pulse {
  0% { opacity: 0.9; transform: scale(0.8); }
  100% { opacity: 0; transform: scale(1.35); }
}

@media (prefers-reduced-motion: reduce) {
  .voice-pulse {
    animation: none;
    opacity: 0.6;
  }
}
</style>
