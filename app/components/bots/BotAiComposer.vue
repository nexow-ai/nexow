<script setup lang="ts">
// The Build-tab AI composer — same PlaceholdersAndVanishInput recipe as Copilot /
// widget chat so the prompt reads as a first-class surface, not a dashed form box.
const props = defineProps<{
  modelValue: string
  generating?: boolean
  error?: string
  /** Tall empty-state hero vs compact strip above an active workflow. */
  hero?: boolean
}>()

const emit = defineEmits<{
  'update:modelValue': [value: string]
  submit: [text: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const composer = ref<{ vanishAndSubmit: () => void; focus: () => void } | null>(null)

// Deliberately only ONE crypto example. These rotate in the placeholder and are the
// first thing a new user reads, so a list of six coin alerts teaches that a bot is a
// coin alert — which is exactly the belief the template catalog was rewritten to undo.
// Every one of these is answerable by the codegen prompt's venue catalog (see
// ~/codegen/botPrompt), so none of them is a suggestion the model has to refuse.
const EXAMPLE_KEYS = ['btc', 'fx', 'frost', 'quake', 'attention', 'archive'] as const

const placeholders = computed(() => EXAMPLE_KEYS.map((k) => t(`bots.promptExamples.${k}`)))

const EXAMPLE_ICONS: Record<(typeof EXAMPLE_KEYS)[number], string> = {
  btc: 'i-lucide-trending-down',
  fx: 'i-lucide-euro',
  frost: 'i-lucide-snowflake',
  quake: 'i-lucide-waves',
  attention: 'i-lucide-flame',
  archive: 'i-lucide-database-backup'
}

const examples = computed(() =>
  EXAMPLE_KEYS.map((k) => ({ icon: EXAMPLE_ICONS[k], text: t(`bots.promptExamples.${k}`) }))
)

function onVanish(text: string) {
  emit('submit', text)
}

function submit() {
  // Button path skips the vanish clear so a failed generate can keep the draft.
  // ⌘↵ still goes through PlaceholdersAndVanishInput → onVanish.
  const text = props.modelValue.trim()
  if (!text || props.generating) return
  emit('submit', text)
}

function useExample(text: string) {
  emit('update:modelValue', text)
  nextTick(() => composer.value?.focus())
}

defineExpose({
  focus: () => composer.value?.focus()
})
</script>

<template>
  <div
    class="bots-ai-composer flex flex-col"
    :class="hero ? 'gap-4' : 'gap-2'"
    data-bots-ai-prompt
  >
    <div v-if="hero" class="flex flex-col items-center gap-1.5 px-1 text-center">
      <span class="flex size-11 items-center justify-center rounded-[min(var(--radius-lg),0.75rem)] bg-primary/15 text-primary ring-1 ring-primary/30">
        <UIcon name="i-lucide-wand-sparkles" class="size-5" />
      </span>
      <h3 class="text-base font-semibold tracking-tight text-highlighted">{{ t('bots.describeTitle') }}</h3>
      <p class="max-w-[18rem] text-[12px] leading-snug text-muted">{{ t('bots.describeHint') }}</p>
    </div>

    <div
      v-else
      class="flex items-center gap-2 px-0.5"
    >
      <UIcon name="i-lucide-wand-sparkles" class="size-3.5 shrink-0 text-primary" />
      <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.describeTitle') }}</span>
    </div>

    <!-- Cap theme-scaled radii: rounded-2xl = --ui-radius×4 (up to 4rem on the
         'xl' preset), which turns this tall shell into a stadium. Same floor as
         Library cards — still follows smaller radii, never exceeds 0.75rem. -->
    <div
      class="composer-shell relative flex flex-col overflow-hidden rounded-[min(var(--radius-lg),0.75rem)] border bg-elevated/60 shadow-sm transition-[border-color,box-shadow] focus-within:border-primary/55 focus-within:shadow-[0_0_0_3px] focus-within:shadow-primary/15"
      :class="[
        hero ? 'min-h-[148px] border-primary/40' : 'min-h-[112px] border-default',
        generating ? 'opacity-80' : ''
      ]"
    >
      <CommonPlaceholdersAndVanishInput
        ref="composer"
        class="composer-field min-h-0 flex-1"
        :model-value="modelValue"
        :placeholders="placeholders"
        :disabled="generating"
        multiline
        :rows="hero ? 4 : 3"
        @update:model-value="emit('update:modelValue', $event)"
        @vanish="onVanish"
      />

      <div class="flex items-center justify-between gap-2 border-t border-default/80 bg-default/40 px-2.5 py-2">
        <div class="flex min-w-0 items-center gap-1">
          <AccountMessagesEmojiTrigger
            :stickers="false"
            side="top"
            align="start"
            @select="(value) => emit('update:modelValue', modelValue + value)"
          />
          <span class="hidden text-[10px] text-dimmed sm:inline">{{ t('bots.promptSubmitHint') }}</span>
          <span class="text-[10px] text-dimmed sm:hidden">⌘↵</span>
        </div>
        <!-- Deliberately NOT the primary solid button: generating only fills the
             form — the one primary CTA of the Build flow is the form's Deploy. -->
        <UButton
          :label="generating ? t('bots.generating') : t('bots.generate')"
          icon="i-lucide-wand-sparkles"
          color="primary"
          variant="subtle"
          size="sm"
          :loading="generating"
          :disabled="!modelValue.trim()"
          @click="submit"
        />
      </div>
    </div>

    <div class="flex flex-wrap gap-1.5" :class="hero ? 'justify-center' : ''">
      <button
        v-for="ex in examples"
        :key="ex.text"
        type="button"
        class="inline-flex max-w-full items-center gap-1.5 rounded-full border border-default bg-default/70 px-2.5 py-1 text-left text-[11px] text-muted transition hover:border-primary/40 hover:bg-primary/5 hover:text-highlighted disabled:opacity-50"
        :disabled="generating"
        @click="useExample(ex.text)"
      >
        <UIcon :name="ex.icon" class="size-3 shrink-0 text-primary/80" />
        <span class="truncate">{{ ex.text }}</span>
      </button>
    </div>

    <p v-if="error" class="truncate text-center text-[11px] text-error" :title="error">{{ error }}</p>
  </div>
</template>

<style scoped>
.composer-field :deep(textarea) {
  min-height: 4.5rem;
  border: none;
  background: transparent;
  border-radius: 0;
  padding: 0.85rem 0.9rem 0.5rem;
  font-size: 0.9375rem;
  line-height: 1.45;
}
.composer-field :deep(textarea:focus) {
  border: none;
  outline: none;
}
.bots-ai-composer[class*='gap-2'] .composer-field :deep(textarea) {
  min-height: 3.25rem;
  padding-top: 0.7rem;
  font-size: 0.875rem;
}
</style>
