<script setup lang="ts">
import type { WidgetVersion } from '~/widgets/db'
import { answerTokens, formatTokens } from '~/codegen/usage'

// Version history list for the Prompt tab. Click a version to restore it
// (version-control rollback). Markup moved verbatim from WidgetPromptPanel.vue.
// Generated versions carry their token spend; manual saves and pre-accounting
// versions have none and show only the timestamp.
defineProps<{
  history: WidgetVersion[]
  activeVersionId: string | null
}>()

const emit = defineEmits<{ restore: [versionId: string] }>()

const { t } = useI18n({ useScope: 'global' })

function shortTime(ts: number): string {
  return new Date(ts).toLocaleString()
}

/** Git-style short commit id from the version UUID (dashes stripped, first 7 chars). */
function shortId(id: string): string {
  return id.replace(/-/g, '').slice(0, 7)
}

/** Input/output(/cache) breakdown shown in the token count's tooltip. */
function usageDetail(v: WidgetVersion): string {
  if (!v.usage) return ''
  const input = formatTokens(v.usage.inputTokens)
  const output = formatTokens(v.usage.outputTokens)
  const cache = v.usage.cacheReadTokens + v.usage.cacheWriteTokens
  return cache
    ? t('library.versionTokensDetailCache', { input, output, cache: formatTokens(cache) })
    : t('library.versionTokensDetail', { input, output })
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
          <span class="flex items-center gap-1.5">
            <span class="font-mono text-primary/70">{{ shortId(v.id) }}</span>
            <span>{{ shortTime(v.createdAt) }}</span>
          </span>
          <UTooltip v-if="v.usage && answerTokens(v.usage) > 0" :text="usageDetail(v)">
            <span class="shrink-0">
              {{ $t('library.versionTokens', { tokens: formatTokens(answerTokens(v.usage)) }) }}
            </span>
          </UTooltip>
        </div>
      </button>
    </div>
  </div>
</template>
