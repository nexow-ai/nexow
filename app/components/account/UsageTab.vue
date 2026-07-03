<script setup lang="ts">
// Account → Usage: the AI accounting history. Lifetime totals over the retained
// events, then one row per generation (widget / link / auto-title), newest first.
// Events are recorded by the AI composables via recordUsage(); this tab only reads.
import type { UsageEvent } from '~/account/usageDb'
import { formatTokens, totalTokens } from '~/ai-codegen/usage'

const { events, loaded, load, clear, totals } = useUsage()
onMounted(() => { void load() })

const KIND_ICON: Record<UsageEvent['kind'], string> = {
  widget: 'i-lucide-box',
  link: 'i-lucide-link',
  title: 'i-lucide-type'
}

function kindLabel(kind: UsageEvent['kind']): string {
  return kind === 'widget' ? 'account.usage.kindWidget' : kind === 'link' ? 'account.usage.kindLink' : 'account.usage.kindTitle'
}

/** 'claude-opus-4-8' → 'opus-4-8' — enough to tell models apart in a tight row. */
function shortModel(id: string): string {
  return id.replace(/^claude-/, '')
}

function shortTime(ts: number): string {
  return new Date(ts).toLocaleString()
}
</script>

<template>
  <!-- The panel body (AccountPanel) owns scrolling; this tab is plain flow content. -->
  <div class="flex flex-col gap-2">
    <!-- Lifetime totals across the retained history. -->
    <div class="rounded-md border border-default p-2">
      <div class="mb-1 flex items-center justify-between">
        <span class="text-xs font-medium text-muted">
          {{ $t('account.usage.generations', events.length) }}
        </span>
        <UButton
          v-if="events.length"
          icon="i-lucide-trash-2"
          color="neutral"
          variant="ghost"
          size="xs"
          :label="$t('account.usage.clear')"
          @click="clear()"
        />
      </div>
      <div class="grid grid-cols-3 gap-2 text-center">
        <div>
          <div class="text-sm font-semibold text-highlighted">{{ formatTokens(totals.inputTokens) }}</div>
          <div class="text-[10px] text-dimmed">{{ $t('account.usage.input') }}</div>
        </div>
        <div>
          <div class="text-sm font-semibold text-highlighted">{{ formatTokens(totals.outputTokens) }}</div>
          <div class="text-[10px] text-dimmed">{{ $t('account.usage.output') }}</div>
        </div>
        <div>
          <div class="text-sm font-semibold text-highlighted">{{ formatTokens(totals.cacheReadTokens + totals.cacheWriteTokens) }}</div>
          <div class="text-[10px] text-dimmed">{{ $t('account.usage.cache') }}</div>
        </div>
      </div>
    </div>

    <!-- Event history, newest first. -->
    <div>
      <p v-if="loaded && !events.length" class="p-2 text-xs text-dimmed">
        {{ $t('account.usage.empty') }}
      </p>
      <div
        v-for="e in events"
        :key="e.id"
        class="mb-1 rounded-md border border-default px-2 py-1.5"
      >
        <div class="flex items-center gap-1.5">
          <UIcon :name="KIND_ICON[e.kind]" class="size-3 shrink-0 text-muted" />
          <span class="min-w-0 flex-1 truncate text-xs text-highlighted" :title="e.label">{{ e.label }}</span>
          <span class="shrink-0 text-[10px] font-medium text-muted">
            {{ $t('account.usage.tokens', { tokens: formatTokens(totalTokens(e.usage)) }) }}
          </span>
        </div>
        <div class="mt-0.5 flex items-center justify-between gap-2 text-[10px] text-dimmed">
          <span class="truncate">{{ $t(kindLabel(e.kind)) }} · {{ shortModel(e.model) }}</span>
          <span class="shrink-0">{{ shortTime(e.time) }}</span>
        </div>
        <div class="text-[10px] text-dimmed">
          {{ $t('account.usage.input') }} {{ formatTokens(e.usage.inputTokens) }}
          · {{ $t('account.usage.output') }} {{ formatTokens(e.usage.outputTokens) }}
          <template v-if="e.usage.cacheReadTokens || e.usage.cacheWriteTokens">
            · {{ $t('account.usage.cache') }} {{ formatTokens(e.usage.cacheReadTokens + e.usage.cacheWriteTokens) }}
          </template>
        </div>
      </div>
    </div>
  </div>
</template>
