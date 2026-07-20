<script setup lang="ts">
// Suggestion list for @mention autocomplete. Rendered IN FLOW right above the
// input (it pushes content instead of floating) — the panel stacks sticky
// headers/tabs with their own z-indexes and the comment thread clips overflow,
// so an absolutely-positioned popup gets covered or cropped.
import type { MentionSuggestion } from '~/composables/community/useMentionSuggestions'

withDefaults(
  defineProps<{ suggestions: MentionSuggestion[], highlighted?: number }>(),
  { highlighted: -1 }
)
const emit = defineEmits<{ (e: 'pick', suggestion: MentionSuggestion): void }>()

const { t } = useI18n({ useScope: 'global' })

function name(suggestion: MentionSuggestion): string {
  return suggestion.display_name || suggestion.username || t('community.post.unnamed')
}
</script>

<template>
  <div class="mb-1.5 overflow-hidden rounded-lg border border-default bg-default shadow-sm">
    <button
      v-for="(suggestion, index) in suggestions"
      :key="suggestion.id"
      type="button"
      class="flex w-full items-center gap-2 px-2 py-1.5 text-left hover:bg-elevated"
      :class="index === highlighted ? 'bg-elevated' : ''"
      @mousedown.prevent="emit('pick', suggestion)"
    >
      <UAvatar :src="suggestion.avatar_url ?? undefined" :alt="name(suggestion)" size="2xs" />
      <span class="min-w-0 flex-1 truncate text-xs text-highlighted">{{ name(suggestion) }}</span>
      <span class="shrink-0 text-[10px] text-dimmed">@{{ suggestion.username }}</span>
    </button>
  </div>
</template>
