<script setup lang="ts">
// The "Runs" view of the Agents panel: the selected agent's run history —
// scheduled sweep runs, run-now runs and Test-tab turns — loaded from agent_runs
// and appended live via Realtime (useAgentRuns). Each row expands into its capped
// step timeline (tool chips + report), reusing the Test tab's visual language.
import { displayAnswerTokens, formatTokens } from '~/codegen/usage'
import type { Agent } from '~/agents/contract'
import type { AgentRunEvent } from '~/agents/runContract'
import { agentToolKind, agentToolTitle } from '~/agents/agentTools'
import { isCloudMode } from '~/sync/mode'

const props = defineProps<{ agent: Agent }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const runsStore = useAgentRuns()
const { runs, loading } = runsStore

const cloud = computed(() => isCloudMode())
const signedIn = computed(() => !!auth.userId.value)
const expanded = ref<string | null>(null)

watch(
  () => [props.agent.id, auth.userId.value] as const,
  ([id, uid]) => {
    expanded.value = null
    if (uid && cloud.value) void runsStore.watchAgent(id)
  },
  { immediate: true }
)

const KIND_ICONS: Record<string, string> = {
  scheduled: 'i-lucide-zap',
  manual: 'i-lucide-play',
  test: 'i-lucide-messages-square'
}
const TOOL_KIND_ICONS: Record<string, string> = {
  search: 'i-lucide-globe',
  db: 'i-lucide-database',
  market: 'i-lucide-chart-candlestick',
  social: 'i-lucide-message-circle',
  vector: 'i-lucide-box',
  account: 'i-lucide-wallet',
  widget: 'i-lucide-layout-grid',
  link: 'i-lucide-link',
  build: 'i-lucide-hammer',
  trade: 'i-lucide-arrow-left-right',
  plug: 'i-lucide-plug',
  memory: 'i-lucide-database',
  signal: 'i-lucide-zap'
}

function statusColor(status: string): string {
  return status === 'ok' ? 'bg-success' : status === 'error' ? 'bg-error' : 'bg-neutral-400'
}
function when(ms: number): string {
  return new Date(ms).toLocaleString()
}
function duration(ms: number | null): string {
  if (ms == null) return ''
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`
}
function stepIcon(e: AgentRunEvent): string {
  if (e.type === 'search') return TOOL_KIND_ICONS.search!
  if (e.type === 'tool') return TOOL_KIND_ICONS[agentToolKind(e.name)] ?? 'i-lucide-wrench'
  return 'i-lucide-text'
}
function stepLabel(e: AgentRunEvent): string {
  if (e.type === 'search') return e.query ? `web.search · ${e.query}` : 'web.search'
  if (e.type === 'tool') return agentToolTitle(e.name)
  return ''
}
function steps(events: AgentRunEvent[]): AgentRunEvent[] {
  return events.filter((e) => e.type !== 'text')
}
</script>

<template>
  <div class="min-h-0 flex-1 overflow-y-auto px-3 py-3">
    <!-- Runs need the cloud runtime: signed-in, cloud storage mode. -->
    <div v-if="!signedIn || !cloud" class="flex flex-col items-center gap-2 py-8 text-center">
      <UIcon name="i-lucide-history" class="size-6 text-dimmed" />
      <p class="max-w-[260px] text-[12px] leading-snug text-muted">
        {{ !signedIn ? t('agents.runs.needAuth') : t('agents.runs.needsCloud') }}
      </p>
    </div>

    <div v-else-if="loading && !runs.length" class="flex justify-center py-8">
      <UIcon name="i-lucide-loader-2" class="size-4 animate-spin text-dimmed" />
    </div>

    <div v-else-if="!runs.length" class="flex flex-col items-center gap-2 py-8 text-center">
      <UIcon name="i-lucide-history" class="size-6 text-dimmed" />
      <p class="max-w-[260px] text-[12px] leading-snug text-muted">{{ t('agents.runs.empty') }}</p>
    </div>

    <ul v-else class="flex flex-col gap-1.5">
      <li v-for="run in runs" :key="run.id" class="rounded-lg border border-default">
        <button
          type="button"
          class="flex w-full items-center gap-2 px-2.5 py-2 text-left"
          @click="expanded = expanded === run.id ? null : run.id"
        >
          <span class="size-2 shrink-0 rounded-full" :class="statusColor(run.status)" />
          <UIcon :name="KIND_ICONS[run.kind] ?? 'i-lucide-zap'" class="size-3.5 shrink-0 text-muted" />
          <span class="text-[11px] font-medium text-highlighted">{{ t('agents.runs.kind.' + run.kind) }}</span>
          <span class="truncate text-[11px] text-dimmed">{{ when(run.startedAt) }}</span>
          <span v-if="run.durationMs != null" class="ml-auto shrink-0 font-mono text-[10px] text-dimmed">
            {{ duration(run.durationMs) }}
          </span>
          <UIcon
            :name="expanded === run.id ? 'i-lucide-chevron-up' : 'i-lucide-chevron-down'"
            class="size-3.5 shrink-0 text-dimmed"
          />
        </button>

        <div v-if="expanded === run.id" class="flex flex-col gap-1.5 border-t border-default px-2.5 py-2">
          <div class="flex flex-wrap items-center gap-1.5 text-[10px] text-dimmed">
            <span v-if="run.model" class="rounded bg-elevated px-1.5 py-0.5 font-mono">{{ run.model.replace(/^claude-/, '') }}</span>
            <span v-if="run.usage" class="rounded bg-elevated px-1.5 py-0.5 font-mono">
              {{ t('agents.runs.tokens', { n: formatTokens(displayAnswerTokens(run.usage, run.summary)) }) }}
            </span>
          </div>

          <!-- Step chips -->
          <div
            v-for="e in steps(run.events)"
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

          <p v-if="run.summary" class="whitespace-pre-wrap break-words text-[12px] leading-snug text-default">
            {{ run.summary }}
          </p>
          <p v-if="run.error" class="text-[11px] text-error">
            {{
              run.error === 'insufficient-credits' ? t('agents.runs.errorCredits')
              : run.error === 'ai_provider_unavailable' ? t('agents.runs.errorProvider')
              : run.error === 'ai_provider_rate_limited' ? t('agents.runs.errorRateLimited')
              : run.error
            }}
          </p>
        </div>
      </li>
    </ul>
  </div>
</template>
