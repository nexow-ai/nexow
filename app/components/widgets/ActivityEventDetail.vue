<script setup lang="ts">
// Everything one activity row knows: who, what, how long, what it cost, the request as the
// owner may see it (redacted and clipped server-side — trimActivityInput), the tail of the
// backend's console, and on demand the run's full log and the rows of the same invocation
// (an agent run, the tools it called, the AI it spent).
import { computed, onMounted, ref } from 'vue'
import type { WidgetActivityEvent } from '~/widgets/stats/activityKinds'
import type { AppRunLog } from '~/widgets/apps/api'
import { eventTokens } from '~/widgets/stats/activity'
import { formatBytes, formatCount, formatMs } from '~/widgets/stats/chartMath'
import type { ActivityRunLog } from '~/composables/widgets/useWidgetActivity'

const props = defineProps<{
  event: WidgetActivityEvent
  loadRunLog: (invocationId: string) => Promise<ActivityRunLog | null>
  loadRelated: (event: WidgetActivityEvent) => Promise<WidgetActivityEvent[]>
}>()

const { t } = useI18n({ useScope: 'global' })
const k = (key: string, params?: Record<string, unknown>) => t(`widget.stats.activity.detail.${key}`, params ?? {})

const details = computed<Record<string, unknown>>(() => (props.event.details && typeof props.event.details === 'object' ? props.event.details : {}))

interface Fact { label: string; value: string; mono?: boolean }

/** 75 → "1 h 15 min": a PC session reads in hours, not milliseconds. */
function minutesText(m: number): string {
  const mins = Math.max(0, Math.round(m))
  return mins < 60 ? `${mins} min` : `${Math.floor(mins / 60)} h ${mins % 60} min`
}

const facts = computed<Fact[]>(() => {
  const e = props.event
  const d = details.value
  const out: Fact[] = []
  const at = new Date(e.created_at)
  out.push({ label: k('time'), value: Number.isNaN(at.getTime()) ? e.created_at : at.toLocaleString() })
  if (e.name) out.push({ label: k('name'), value: e.name, mono: true })
  if (typeof d.method === 'string') out.push({ label: k('method'), value: d.method, mono: true })
  if (e.http_status) out.push({ label: k('http'), value: String(e.http_status), mono: true })
  if (e.duration_ms !== null) out.push({ label: k('duration'), value: formatMs(e.duration_ms) })
  if (typeof d.cache === 'string' && d.cache !== 'bypass') out.push({ label: k('cache'), value: d.cache })
  if (typeof d.tier === 'string') out.push({ label: k('tier'), value: d.tier })
  if (e.wa_calls !== null) out.push({ label: k('waCalls'), value: formatCount(e.wa_calls) })
  if (e.model) out.push({ label: k('model'), value: e.model, mono: true })
  if (e.tokens) {
    out.push({ label: k('tokens'), value: formatCount(eventTokens(e)) })
    out.push({
      label: k('tokenSplit'),
      value: [
        `${k('input')} ${formatCount(e.tokens.inputTokens ?? 0)}`,
        `${k('output')} ${formatCount(e.tokens.outputTokens ?? 0)}`,
        `${k('cacheRead')} ${formatCount(e.tokens.cacheReadTokens ?? 0)}`,
        `${k('cacheWrite')} ${formatCount(e.tokens.cacheWriteTokens ?? 0)}`
      ].join(' · ')
    })
  }
  if (e.category === 'ai') {
    out.push({ label: k('credits'), value: formatCount(e.credits) })
    if (e.mode) out.push({ label: k('mode'), value: k(`modes.${e.mode}`) })
  }
  if (typeof d.inBytes === 'number' || typeof d.outBytes === 'number') {
    out.push({ label: k('bytes'), value: `${k('received')} ${formatBytes(Number(d.inBytes ?? 0))} · ${k('sent')} ${formatBytes(Number(d.outBytes ?? 0))}` })
  }
  if (typeof d.ticks === 'number') out.push({ label: k('ticks'), value: `${formatCount(d.ticks)}${typeof d.failed === 'number' && d.failed > 0 ? ` · ${k('failedTicks', { n: formatCount(d.failed) })}` : ''}` })
  if (e.category === 'compute') {
    out.push({ label: k('credits'), value: formatCount(e.credits) })
    if (typeof d.provider === 'string') out.push({ label: k('machine'), value: [d.os, d.size, d.provider, d.region].filter((v) => typeof v === 'string').join(' · '), mono: true })
    if (typeof d.sessionMinutes === 'number') out.push({ label: k('session'), value: minutesText(d.sessionMinutes) })
    if (typeof d.storageGb === 'number') out.push({ label: k('storage'), value: `${d.storageGb} GB` })
  }
  if (e.caller_username || e.caller_id || e.caller_role) {
    const who = e.caller_username ? `@${e.caller_username}` : e.caller_id ? e.caller_id.slice(0, 8) : k('anonymous')
    out.push({ label: k('caller'), value: e.caller_role ? `${who} · ${e.caller_role}` : who })
  }
  if (typeof d.rounds === 'number') out.push({ label: k('rounds'), value: `${d.rounds}${typeof d.maxRounds === 'number' ? ` / ${d.maxRounds}` : ''}` })
  if (Array.isArray(d.tools) && d.tools.length) out.push({ label: k('tools'), value: (d.tools as unknown[]).map(String).join(', '), mono: true })
  if (typeof d.trigger === 'string') out.push({ label: k('trigger'), value: d.trigger })
  if (typeof d.errorCode === 'string') out.push({ label: k('errorCode'), value: d.errorCode, mono: true })
  if (typeof d.versionId === 'string') out.push({ label: k('version'), value: d.versionId.slice(0, 12), mono: true })
  if (e.invocation_id) out.push({ label: k('invocation'), value: e.invocation_id.slice(0, 8), mono: true })
  return out
})

/** The request as the owner may see it: whichever of input / query / body was kept. */
const request = computed(() => {
  const d = details.value
  const shown = d.input ?? d.body ?? d.query
  if (shown === undefined || shown === null) return null
  try {
    return JSON.stringify(shown, null, 2)
  } catch {
    return String(shown)
  }
})

const message = computed(() => {
  const d = details.value
  if (typeof d.error === 'string') return d.error
  if (typeof d.answer === 'string') return d.answer
  return props.event.summary
})

const logTail = computed<AppRunLog[]>(() => (Array.isArray(details.value.logTail) ? (details.value.logTail as AppRunLog[]) : []))
const logCount = computed(() => (typeof details.value.logCount === 'number' ? details.value.logCount : logTail.value.length))

// ---- on demand ------------------------------------------------------------------------

const canLoadRun = computed(() => !!props.event.invocation_id && (props.event.category === 'backend' || props.event.category === 'api'))
const run = ref<ActivityRunLog | null>(null)
const runState = ref<'idle' | 'loading' | 'none'>('idle')
async function showRun() {
  if (!props.event.invocation_id) return
  runState.value = 'loading'
  run.value = await props.loadRunLog(props.event.invocation_id).catch(() => null)
  runState.value = run.value ? 'idle' : 'none'
}

const related = ref<WidgetActivityEvent[]>([])
onMounted(async () => {
  if (props.event.invocation_id || props.event.parent_invocation_id) {
    related.value = await props.loadRelated(props.event).catch(() => [])
  }
})

function relatedLabel(e: WidgetActivityEvent): string {
  const key = `widget.stats.activity.kinds.${e.kind}`
  const label = t(key)
  const kind = label === key ? e.kind : label
  const extra = e.category === 'ai'
    ? t('widget.stats.activity.creditsShort', { n: formatCount(e.credits) })
    : e.duration_ms !== null ? formatMs(e.duration_ms) : ''
  return [kind, e.name, extra].filter(Boolean).join(' · ')
}
</script>

<template>
  <div class="flex flex-col gap-2 bg-elevated/30 px-3 py-2 text-[11px]" data-testid="activity-detail">
    <p v-if="message" class="whitespace-pre-wrap break-words text-muted">{{ message }}</p>

    <dl class="grid grid-cols-[max-content_1fr] gap-x-3 gap-y-0.5">
      <template v-for="f in facts" :key="f.label">
        <dt class="text-dimmed">{{ f.label }}</dt>
        <dd class="min-w-0 break-words text-highlighted" :class="{ 'font-mono': f.mono }">{{ f.value }}</dd>
      </template>
    </dl>

    <div v-if="request" class="flex flex-col gap-0.5">
      <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ k('request') }}</span>
      <pre class="max-h-48 overflow-auto rounded bg-elevated p-2 font-mono text-[10px] leading-snug text-muted" data-testid="activity-request">{{ request }}</pre>
    </div>

    <div v-if="logTail.length" class="flex flex-col gap-0.5">
      <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ k('logTail', { shown: logTail.length, n: logCount }) }}</span>
      <WidgetsAppRunLogs :logs="logTail" />
    </div>

    <div v-if="canLoadRun" class="flex flex-col gap-1">
      <UButton
        v-if="!run && runState !== 'none'"
        size="xs"
        variant="soft"
        color="neutral"
        class="self-start"
        icon="i-lucide-scroll-text"
        :loading="runState === 'loading'"
        :label="k('runLog')"
        @click="showRun"
      />
      <span v-else-if="runState === 'none'" class="text-dimmed">{{ k('noRunLog') }}</span>
      <WidgetsAppRunLogs v-if="run" :logs="run.logs" :error="run.error" />
    </div>

    <div v-if="related.length" class="flex flex-col gap-0.5">
      <span class="text-[10px] font-medium uppercase tracking-wide text-dimmed">{{ k('related') }}</span>
      <ul class="flex flex-col gap-0.5">
        <li v-for="r in related" :key="r.id" class="flex items-center gap-1.5 text-muted">
          <span class="size-1.5 shrink-0 rounded-full" :class="r.status === 'ok' ? 'bg-success' : 'bg-error'" aria-hidden="true" />
          <span class="min-w-0 truncate">{{ relatedLabel(r) }}</span>
        </li>
      </ul>
    </div>
  </div>
</template>
