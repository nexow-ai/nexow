<script setup lang="ts">
// Pluggable multi-select chips for Discover content kinds. Icon-only with
// UTooltip / aria-label for the name. Each chip toggles independently; none
// selected means "show everything".
import type { ContentKindFilter } from '~/utils/community/contentKindFilter'
import { AGENTS_ICON } from '~/composables/ui-chrome/useAgentsPanel'

const props = defineProps<{
  modelValue: ContentKindFilter[]
}>()

const emit = defineEmits<{
  'update:modelValue': [value: ContentKindFilter[]]
}>()

const { t } = useI18n({ useScope: 'global' })

const items = computed(() => [
  { value: 'widget' as const, label: t('community.filters.widgets'), icon: 'i-lucide-box' },
  { value: 'bot' as const, label: t('community.filters.bots'), icon: 'i-lucide-bot' },
  { value: 'agent' as const, label: t('community.filters.agents'), icon: AGENTS_ICON },
  { value: 'video' as const, label: t('community.filters.videos'), icon: 'i-lucide-video' },
  { value: 'image' as const, label: t('community.filters.images'), icon: 'i-lucide-image' }
])

function selected(value: ContentKindFilter): boolean {
  return props.modelValue.includes(value)
}

function toggle(value: ContentKindFilter) {
  if (selected(value)) {
    emit('update:modelValue', props.modelValue.filter((k) => k !== value))
    return
  }
  emit('update:modelValue', [...props.modelValue, value])
}

function itemClass(value: ContentKindFilter): string {
  return selected(value)
    ? 'bg-elevated text-highlighted shadow-xs ring-1 ring-inset ring-accented'
    : 'text-muted hover:bg-elevated/70 hover:text-highlighted'
}
</script>

<template>
  <div
    class="flex flex-wrap items-center gap-1"
    role="group"
    :aria-label="t('community.filters.contentKinds')"
  >
    <UTooltip
      v-for="item in items"
      :key="item.value"
      :text="item.label"
    >
      <button
        type="button"
        class="flex size-8 shrink-0 items-center justify-center rounded-full transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        :class="itemClass(item.value)"
        :aria-label="item.label"
        :aria-pressed="selected(item.value)"
        @click="toggle(item.value)"
      >
        <UIcon :name="item.icon" class="size-3.5 shrink-0" />
      </button>
    </UTooltip>
  </div>
</template>
