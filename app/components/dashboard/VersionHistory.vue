<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { formatTokens, totalTokens } from '~/ai-codegen/usage'

// Version history list for the Prompt tab. Click a version to restore it
// (version-control rollback). Markup moved verbatim from WidgetPromptPanel.vue.
// Generated versions carry their token spend; manual saves and pre-accounting
// versions have none and show only the timestamp.
defineProps<{
  history: WidgetVersion[]
  activeVersionId: string | null
}>()

const emit = defineEmits<{ restore: [versionId: string] }>()

function shortTime(ts: number): string {
  return new Date(ts).toLocaleString()
}

/** Input/output breakdown for the hover title on the token count. */
function usageDetail(v: WidgetVersion): string {
  if (!v.usage) return ''
  const cache = v.usage.cacheReadTokens + v.usage.cacheWriteTokens
  const parts = [`in ${formatTokens(v.usage.inputTokens)}`, `out ${formatTokens(v.usage.outputTokens)}`]
  if (cache) parts.push(`cache ${formatTokens(cache)}`)
  return parts.join(' · ')
}
</script>

<template>
  <div class="flex min-h-40 flex-1 flex-col">
    <div class="mb-1 shrink-0 text-xs font-medium text-muted">{{ $t('library.history') }}</div>
    <div class="min-h-0 flex-1 overflow-auto">
      <p v-if="!history.length" class="text-xs text-dimmed">{{ $t('library.noVersions') }}</p>
      <button
        v-for="v in history"
        :key="v.id"
        class="mb-1 w-full rounded-md border px-2 py-1.5 text-left transition-colors"
        :class="v.id === activeVersionId
          ? 'border-primary/60 bg-primary/10'
          : 'border-default hover:bg-default/50'"
        @click="emit('restore', v.id)"
      >
        <div class="truncate text-xs text-highlighted">{{ v.prompt }}</div>
        <div class="flex items-center justify-between gap-2 text-[10px] text-dimmed">
          <span>{{ shortTime(v.createdAt) }}</span>
          <span v-if="v.usage" class="shrink-0" :title="usageDetail(v)">
            {{ $t('library.versionTokens', { tokens: formatTokens(totalTokens(v.usage)) }) }}
          </span>
        </div>
      </button>
    </div>
  </div>
</template>
