<script setup lang="ts">
// The CLI's working line while a turn runs: the Nexow mark at work, a rotating verb (or
// the tool in flight), the elapsed seconds, a token estimate and "esc to interrupt".
// Reads the LOCAL timeline while this tab owns the turn, and the job's checkpointed
// progress when the build runs elsewhere (a closed tab's sweep, another device).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { useWidgetBuildLive, useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import { sumTurnUsage } from '~/codegen/turnEvents'
import { formatTokens } from '~/codegen/usage'
import { probeHostLabel } from '~/codegen/probe'

const props = defineProps<{
  widgetId: string
  /** A fold (compaction) is running instead of a build. */
  compacting?: boolean
  queued?: number
}>()
const emit = defineEmits<{ stop: [] }>()

const { t, tm, rt } = useI18n({ useScope: 'global' })
const generation = useWidgetGeneration(props.widgetId)
const builds = useWidgetBuildState()
const buildLive = useWidgetBuildLive()

const now = ref(Date.now())
const verb = ref('')
let lastVerb = ''
const reducedMotion = ref(false)
let clockTimer: ReturnType<typeof setInterval> | null = null
let verbTimer: ReturnType<typeof setInterval> | null = null

function verbs(): string[] {
  const raw = tm('widget.status.verbs') as unknown
  if (!Array.isArray(raw) || !raw.length) return []
  return (raw as unknown[]).map((entry) => (typeof entry === 'string' ? entry : rt(entry as never)))
}
function pickVerb(): void {
  const list = verbs()
  if (!list.length) { verb.value = ''; return }
  if (reducedMotion.value) { verb.value = list[0]!; return }
  let next = list[Math.floor(Math.random() * list.length)]!
  if (list.length > 1 && next === lastVerb) next = list[(list.indexOf(next) + 1) % list.length]!
  lastVerb = next
  verb.value = next
}

onMounted(() => {
  reducedMotion.value = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
  pickVerb()
  clockTimer = setInterval(() => { now.value = Date.now() }, 1000)
  if (!reducedMotion.value) verbTimer = setInterval(pickVerb, 4000)
})
onBeforeUnmount(() => {
  if (clockTimer) clearInterval(clockTimer)
  if (verbTimer) clearInterval(verbTimer)
})

const build = computed(() => builds.value[props.widgetId])
/** This tab owns the turn (its events are live); otherwise the job's progress paints. */
const local = computed(() => generation.generating.value)
/** Off-tab rows: the slice this tab is streaming beats the job's throttled checkpoint. */
const timeline = computed(() => (local.value ? generation.events.value : (buildLive.value[props.widgetId] ?? build.value?.events ?? generation.events.value)))
const startedAt = computed(() => (local.value ? generation.startedAt.value : null) ?? build.value?.createdAt ?? build.value?.updatedAt ?? generation.startedAt.value ?? null)
const elapsed = computed(() => {
  const from = startedAt.value
  return from ? Math.max(0, Math.floor((now.value - from) / 1000)) : 0
})
const tokens = computed(() => sumTurnUsage(timeline.value).outputTokens + (local.value ? Math.round(generation.outputChars.value / 3.5) : 0))

/** The newest thing still in flight on the timeline, which beats the verb. */
const activity = computed(() => {
  if (props.compacting) return t('widget.status.compacting')
  if (generation.phase.value === 'repairing') return t('widget.status.repairing')
  const ev = timeline.value
  for (let i = ev.length - 1; i >= 0; i--) {
    const e = ev[i]!
    if (e.type === 'agent' && e.status === 'working' && e.role !== 'verifier') {
      return t('widget.status.agent', { role: t(`widget.chat.cli.task.${e.role}`), title: e.title ?? '' })
    }
    if (e.type === 'tool' && e.status === 'running' && !e.agent) {
      const input = e.input ?? {}
      const path = typeof input.path === 'string' ? input.path : ''
      if (e.name === 'write_file' || e.name === 'edit_file' || e.name === 'write_widget') return t('widget.status.writing', { file: path || 'index.js' })
      if (e.name === 'read_file' || e.name === 'get_venue_doc') return t('widget.status.reading', { file: path })
      if (e.name === 'probe_url') return t('widget.status.testing', { host: probeHostLabel(typeof input.url === 'string' ? input.url : path) })
      if (e.name === 'search_public_apis' || e.name === 'web_search') return t('widget.status.searching', { query: typeof input.query === 'string' ? input.query : '' })
    }
  }
  if (!local.value && build.value) return `${verb.value} · ${t('widget.status.background')}`
  return verb.value
})
</script>

<template>
  <div class="wc-status" role="status" aria-live="polite">
    <WidgetsChatWorkingMark class="wc-status-glyph" />
    <span class="wc-status-verb">{{ activity }}…</span>
    <span class="wc-status-meta wc-dim tabular-nums">
      ({{ elapsed }}s<template v-if="tokens > 0"> · {{ t('widget.status.tokens', { count: formatTokens(tokens) }) }}</template><template v-if="queued"> · {{ t('widget.status.queued', { count: queued }) }}</template> ·
      <button type="button" class="wc-status-stop" @click="emit('stop')">
        <i18n-t keypath="widget.status.escToInterrupt" tag="span" scope="global">
          <template #key><UKbd value="escape" size="sm" class="wc-status-kbd" /></template>
        </i18n-t>
      </button>)
    </span>
  </div>
</template>
