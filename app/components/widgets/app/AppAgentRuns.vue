<script setup lang="ts">
// One declared agent's run history in the Agents tab — scheduled runs, Run now and runs
// its backend asked for — from widget_app_runs (trigger 'agent'). Each row expands into its
// step timeline (tool chips, consults, orders) and its report. The retired Agents panel's
// timeline, reading the rows the platform now writes.
import { displayAnswerTokens, formatTokens, type TokenUsage } from '~/codegen/usage'
import type { AgentRunEvent } from '~/agents/runContract'
import type { AppRunRow } from '~/widgets/apps/api'

const props = defineProps<{ runs: AppRunRow[]; limit?: number }>()

const { t } = useI18n({ useScope: 'global' })
const expanded = ref<string | null>(null)
const shown = computed(() => props.runs.slice(0, props.limit ?? 5))

// A cloud agent's tools are a short fixed list (agentTools.ts' deployed set), labelled here
// rather than through agentTools, which would pull the whole Copilot tool table into this
// tab. Anything else is one of the app's own backend tools, shown by its name.
const STEPS: Record<string, { label: string; icon: string }> = {
  market_history: { label: 'market.history', icon: 'i-lucide-chart-candlestick' },
  account_snapshot: { label: 'account.snapshot', icon: 'i-lucide-wallet' },
  query_database: { label: 'db.query', icon: 'i-lucide-database' },
  place_order: { label: 'order.place', icon: 'i-lucide-arrow-left-right' },
  close_position: { label: 'position.close', icon: 'i-lucide-arrow-left-right' },
  memory_read: { label: 'memory.read', icon: 'i-lucide-brain' },
  memory_write: { label: 'memory.write', icon: 'i-lucide-brain' },
  emit_signal: { label: 'signal.emit', icon: 'i-lucide-zap' }
}

function statusColor(status: string): string {
  return status === 'ok' ? 'bg-success' : status === 'error' ? 'bg-error' : 'bg-neutral-400'
}
function when(iso: string | null): string {
  return iso ? new Date(iso).toLocaleString() : ''
}
function duration(ms: number | null): string {
  if (ms == null) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}
function isConsult(e: AgentRunEvent): boolean {
  return e.type === 'tool' && e.name.startsWith('consult_')
}
function stepIcon(e: AgentRunEvent): string {
  if (e.type === 'search') return 'i-lucide-globe'
  if (isConsult(e)) return 'i-lucide-messages-square'
  if (e.type === 'tool') return STEPS[e.name]?.icon ?? 'i-lucide-wrench'
  return 'i-lucide-text'
}
function stepLabel(e: AgentRunEvent): string {
  if (e.type === 'search') return e.query ? `web.search · ${e.query}` : 'web.search'
  if (isConsult(e) && e.type === 'tool') return t('widget.agents.consulted', { name: e.name.slice('consult_'.length) })
  if (e.type === 'tool') return STEPS[e.name]?.label ?? e.name
  return ''
}
function steps(run: AppRunRow): AgentRunEvent[] {
  return (run.events ?? []).filter((e) => e.type !== 'text')
}
function tokens(run: AppRunRow): string {
  return formatTokens(displayAnswerTokens(run.usage as TokenUsage, run.summary ?? ''))
}
</script>

<template>
  <p v-if="!shown.length" class="px-0.5 text-[11px] text-dimmed">{{ t('widget.agents.noRuns') }}</p>
  <ul v-else class="flex flex-col gap-1.5">
    <li v-for="run in shown" :key="run.id" class="rounded-md border border-default">
      <button
        type="button"
        class="flex w-full items-center gap-2 px-2 py-1.5 text-left"
        @click="expanded = expanded === run.id ? null : run.id"
      >
        <span class="size-2 shrink-0 rounded-full" :class="statusColor(run.status)" />
        <span class="truncate text-[11px] text-muted">{{ when(run.started_at) }}</span>
        <span v-if="run.duration_ms != null" class="ml-auto shrink-0 font-mono text-[10px] text-dimmed">{{ duration(run.duration_ms) }}</span>
        <UIcon :name="expanded === run.id ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'" class="size-3.5 shrink-0 text-dimmed" />
      </button>

      <div v-if="expanded === run.id" class="flex flex-col gap-1.5 border-t border-default px-2 py-2">
        <div class="flex flex-wrap items-center gap-1.5 text-[10px] text-dimmed">
          <span v-if="run.model" class="rounded bg-elevated px-1.5 py-0.5 font-mono">{{ run.model.replace(/^claude-/, '') }}</span>
          <span v-if="run.usage" class="rounded bg-elevated px-1.5 py-0.5 font-mono">{{ t('widget.agents.tokens', { n: tokens(run) }) }}</span>
        </div>
        <div
          v-for="e in steps(run)"
          :key="e.id"
          class="flex items-center gap-1.5 rounded-md border border-default bg-elevated/50 px-2 py-1"
        >
          <UIcon :name="stepIcon(e)" class="size-3 shrink-0 text-muted" />
          <span class="truncate font-mono text-[11px] text-muted">{{ stepLabel(e) }}</span>
          <UIcon
            v-if="e.type !== 'text'"
            :name="e.status === 'error' ? 'i-lucide-x' : 'i-lucide-check'"
            class="ml-auto size-3 shrink-0"
            :class="e.status === 'error' ? 'text-error' : 'text-success'"
          />
        </div>
        <p v-if="run.summary" class="whitespace-pre-wrap break-words text-[12px] leading-snug text-default">{{ run.summary }}</p>
        <p v-if="run.error" class="break-words text-[11px] text-error">{{ run.error }}</p>
      </div>
    </li>
  </ul>
</template>
