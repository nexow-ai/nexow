<script setup lang="ts">
// Answer options — the buttons an assistant offers you to reply with, and the
// example prompts an empty chat offers you to start with.
//
// These used to be pills: small, rounded-full, tinted. That is the shape this app
// (and every other) uses for STATUS — a badge you read, not a control you press —
// so the one place the conversation actually waits for a decision looked like
// metadata. They are now what they are: full-width rows with a pick marker, a
// hover lift and a trailing arrow, stacked so a sentence-length option stays
// readable instead of being truncated into a chip.
//
// Shared by the widget creator's quick replies (PromptChat) and the Copilot's
// starter examples, so "here is a choice" looks identical wherever it appears.
const props = withDefaults(
  defineProps<{
    options: string[]
    /** Small caption above the list, e.g. "Reply with". */
    label?: string
    /** Leading icon per row. Defaults to the pick marker (a hollow → filled dot). */
    icon?: string
    disabled?: boolean
    /** 'answer' — replying to a question; 'example' — starting a conversation. */
    variant?: 'answer' | 'example'
  }>(),
  { variant: 'answer', disabled: false }
)

const emit = defineEmits<{ select: [value: string] }>()

const rows = computed(() => props.options.filter((o) => o.trim().length))
</script>

<template>
  <div v-if="rows.length" class="choice-options" :class="`choice-options--${variant}`" role="group" :aria-label="label">
    <p v-if="label" class="choice-options-label">{{ label }}</p>
    <button
      v-for="(opt, i) in rows"
      :key="i"
      type="button"
      class="choice-option"
      :disabled="disabled"
      :style="{ '--choice-delay': `${Math.min(i, 6) * 45}ms` }"
      @click="emit('select', opt)"
    >
      <UIcon v-if="icon" :name="icon" class="choice-option-icon" />
      <span v-else class="choice-option-marker" aria-hidden="true" />
      <span class="choice-option-text">{{ opt }}</span>
      <UIcon name="i-lucide-arrow-right" class="choice-option-arrow" />
    </button>
  </div>
</template>

<style scoped>
.choice-options {
  display: flex;
  flex-direction: column;
  gap: 0.3rem;
}

.choice-options-label {
  font-size: 9.5px;
  font-weight: 650;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ui-text-dimmed);
}

.choice-option {
  display: flex;
  width: 100%;
  align-items: center;
  gap: 0.45rem;
  border-radius: calc(var(--ui-radius) * 1.5);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 32%, var(--ui-border));
  background: color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
  padding: 0.35rem 0.5rem;
  text-align: start;
  font-size: 11.5px;
  font-weight: 550;
  line-height: 1.35;
  color: var(--ui-text-highlighted);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    box-shadow 0.15s ease,
    transform 0.15s ease;
  animation: choice-in 0.28s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--choice-delay, 0ms);
}

.choice-option:hover:not(:disabled),
.choice-option:focus-visible {
  border-color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  box-shadow: 0 6px 18px -12px color-mix(in oklch, var(--ui-primary) 80%, transparent);
  transform: translateY(-1px);
  outline: none;
}

.choice-option:active:not(:disabled) {
  transform: translateY(0);
}

.choice-option:disabled {
  opacity: 0.5;
  cursor: default;
}

/* The pick marker: a hollow dot that fills under the pointer — the clearest
   "this is a choice you make" signal there is, and the reason these no longer
   read as badges. */
.choice-option-marker {
  position: relative;
  flex-shrink: 0;
  width: 0.65rem;
  height: 0.65rem;
  border-radius: 9999px;
  border: 1.5px solid color-mix(in oklch, var(--ui-primary) 55%, transparent);
  transition: border-color 0.15s ease, box-shadow 0.15s ease;
}

.choice-option-marker::after {
  content: '';
  position: absolute;
  inset: 2px;
  border-radius: 9999px;
  background: var(--ui-primary);
  opacity: 0;
  transform: scale(0.4);
  transition: opacity 0.15s ease, transform 0.15s ease;
}

.choice-option:hover:not(:disabled) .choice-option-marker::after,
.choice-option:focus-visible .choice-option-marker::after {
  opacity: 1;
  transform: scale(1);
}

.choice-option-icon {
  flex-shrink: 0;
  width: 0.85rem;
  height: 0.85rem;
  color: var(--ui-primary);
}

.choice-option-text {
  min-width: 0;
  flex: 1;
}

.choice-option-arrow {
  flex-shrink: 0;
  width: 0.8rem;
  height: 0.8rem;
  color: var(--ui-text-dimmed);
  opacity: 0;
  transform: translateX(-3px);
  transition: opacity 0.15s ease, transform 0.15s ease, color 0.15s ease;
}

.choice-option:hover:not(:disabled) .choice-option-arrow,
.choice-option:focus-visible .choice-option-arrow {
  opacity: 1;
  transform: none;
  color: var(--ui-primary);
}

/* Examples sit in a centered empty state, so they read as a menu of starting
   points rather than as a reply to something. */
.choice-options--example .choice-option {
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
  border-color: var(--ui-border);
}

@keyframes choice-in {
  from {
    opacity: 0;
    transform: translateY(4px);
  }
  to {
    opacity: 1;
    transform: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .choice-option {
    animation: none;
    transition: none;
  }

  .choice-option:hover:not(:disabled) {
    transform: none;
  }
}
</style>
