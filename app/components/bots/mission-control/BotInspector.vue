<script setup lang="ts">
// The right rail of Mission Control: everything about the selected bot. Reads its
// config (source · heartbeat · outputs), exposes the fleet controls (run now / pause
// / edit / delete), and shows its live run history — a clickable sparkline that
// drives the logs viewer below. Editing reuses the EXISTING editor (BotGuidedForm
// + the pure app/bots/builder helpers) inside a nested modal, so there's no second
// bot editor to keep in sync. When nothing is selected it shows a gentle hint.
import type { BotRow, RunResult } from '~/composables/bots/useBots'
import type { RunRow } from '~/composables/bots/useBotRuns'
import type { Json } from '~/types/database.types'
import type { BotSpec, Delivery, ProcessorKind } from '~/bots/contract'
import { validateSpec, normalizeDeliveries, scheduleToMs } from '~/bots/contract'
import {
  emptyBuilder,
  rowToBuilder,
  builderToSpec,
  withProcessor,
  toggleDelivery,
  sourceSummary,
  isAccountProcessor,
  deliveryConfigError,
  type BotBuilder
} from '~/bots/builder'
import { builderToDoc, serializeBotDoc } from '~/bots/source'
import BotRunSparkline from './BotRunSparkline.vue'
import BotLogsViewer from './BotLogsViewer.vue'
import BotGuidedForm from '../BotGuidedForm.vue'
import BotHealthLine from '../BotHealthLine.vue'

const props = defineProps<{
  bot: BotRow | null
  selectedRunId: string | null
}>()
const emit = defineEmits<{
  'update:selectedRunId': [id: string | null]
  deleted: [id: string]
}>()

const { t } = useI18n({ useScope: 'global' })
const store = useBots()
const runsStore = useBotRuns()
const cloud = useBotConnections()

const spec = computed(() => (props.bot?.spec as unknown as BotSpec | null) ?? null)
const deliveries = computed<Delivery[]>(() => (props.bot ? normalizeDeliveries(props.bot.delivery) : []))
const DELIVERY_ICON: Record<Delivery, string> = {
  notify: 'i-lucide-bell',
  bus: 'i-lucide-layout-dashboard',
  webhook: 'i-lucide-webhook',
  db: 'i-lucide-database'
}
const DELIVERY_LABEL: Record<Delivery, string> = {
  notify: 'bots.mc.outputs.inbox',
  bus: 'bots.mc.outputs.widgets',
  webhook: 'bots.mc.outputs.webhook',
  db: 'bots.mc.outputs.database'
}

// Runs for this bot (the shared store filters cheaply), newest first.
const botRuns = computed<RunRow[]>(() =>
  props.bot ? runsStore.runs.value.filter((r) => r.bot_id === props.bot!.id) : []
)
// The run whose logs we show: the explicit selection if it belongs to this bot, else
// the most recent one.
const activeRun = computed<RunRow | null>(() => {
  if (!props.bot) return null
  return botRuns.value.find((r) => r.id === props.selectedRunId) ?? botRuns.value[0] ?? null
})
const activeLogs = computed(() => (activeRun.value?.logs as { level?: string; message: string; time?: number }[]) ?? [])

const statusColor = (s: string | null) => (s === 'ok' ? 'success' : s === 'error' ? 'error' : 'neutral')
const relTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '')

const heartbeatLabel = computed(() => {
  if (!props.bot || !spec.value) return ''
  if (isAccountProcessor(spec.value.processor)) return t('bots.eventDriven')
  return `${t('bots.every')} ${props.bot.schedule}`
})

// ── controls ─────────────────────────────────────────────────────────────────
const busy = ref(false)
const resuming = ref(false)
const runError = ref('')

async function toggleEnabled() {
  if (!props.bot) return
  try { await store.setEnabled(props.bot.id, !props.bot.enabled) } catch { /* refetch surfaces state */ }
}

/** Un-pause a bot the executor stopped: clears the failure streak and the backoff
 *  it accumulated, so the fix is tested on the next sweep rather than hours later. */
async function resume() {
  const bot = props.bot
  if (!bot || resuming.value) return
  resuming.value = true
  runError.value = ''
  try {
    await store.resume(bot.id)
  } catch (e) {
    runError.value = e instanceof Error ? e.message : t('bots.health.resumeFailed')
  } finally {
    resuming.value = false
  }
}

async function runNow() {
  const bot = props.bot
  if (!bot || busy.value) return
  busy.value = true
  runError.value = ''
  try {
    const res: RunResult = await store.runNow(bot.id)
    // Optimistically thread the run into the shared store so the timeline + sparkline
    // update instantly; the Realtime INSERT that follows dedupes by id.
    if (res.runId) {
      const now = new Date().toISOString()
      runsStore.add({
        id: res.runId,
        bot_id: bot.id,
        user_id: bot.user_id,
        started_at: now,
        finished_at: now,
        status: res.status,
        duration_ms: res.durationMs ?? null,
        logs: (res.logs ?? []) as unknown as Json,
        usage: null,
        error: res.error
      })
      emit('update:selectedRunId', res.runId)
    }
    if (res.status === 'error' && res.error) runError.value = res.error
  } catch (e) {
    runError.value = e instanceof Error ? e.message : 'Run failed'
  } finally {
    busy.value = false
  }
}

async function remove() {
  const bot = props.bot
  if (!bot) return
  try {
    await store.remove(bot.id)
    emit('deleted', bot.id)
  } catch { /* refetch surfaces state */ }
}

// ── edit (reuses the existing guided form) ───────────────────────────────────
const editOpen = ref(false)
const builder = reactive<BotBuilder>(emptyBuilder())
const saving = ref(false)
const saveError = ref('')

function openEdit() {
  if (!props.bot) return
  Object.assign(builder, rowToBuilder(props.bot))
  saveError.value = ''
  void cloud.load()
  editOpen.value = true
}
function onPatch(patch: Partial<BotBuilder>) { Object.assign(builder, patch) }
function onPickProcessor(kind: ProcessorKind) { Object.assign(builder, withProcessor(builder, kind)) }
function onToggleDelivery(d: Delivery) { builder.delivery = toggleDelivery(builder.delivery, d) }

async function saveEdit() {
  if (!props.bot || saving.value) return
  const check = validateSpec(builderToSpec(builder))
  if (!check.ok) { saveError.value = check.error; return }
  // Same guard as the panel: a wired db output needs a complete destination, and
  // the bots table enforces it — catch it here with a message instead of letting
  // Postgres reject the update.
  const deliveryErr = deliveryConfigError(builder)
  if (deliveryErr) { saveError.value = t('bots.' + deliveryErr); return }
  saving.value = true
  saveError.value = ''
  try {
    // Through the history, exactly as the Bots panel's form save is. This is the OTHER
    // place a bot can be edited, and a surface that wrote the row directly would punch a
    // hole in the record: the commit list below would be missing every change made from
    // Mission Control, which is precisely where an operator edits a bot that is misbehaving.
    const res = await versions.commit({
      prompt: t('bots.formEdit'),
      code: serializeBotDoc(builderToDoc(builder)),
      origin: 'manual'
    })
    // `applied` is the save; a history write that failed is worth reporting but is not a
    // reason to claim the edit was lost when the bot is already running it.
    if (!res.applied) { saveError.value = versions.error.value ?? t('bots.saveFailed'); return }
    editOpen.value = false
  } catch (e) {
    saveError.value = e instanceof Error ? e.message : 'Could not save'
  } finally {
    saving.value = false
  }
}

// ── version history ───────────────────────────────────────────────────────────
// The same record the workbench's rail draws, in the form factor this column has room
// for: a list rather than the narrow vertical rail, which is shaped to sit BESIDE a
// conversation and would be a stripe of nothing here.
const versions = useBotVersions(() => props.bot?.id ?? null)
const restoringId = ref<string | null>(null)

watch(() => props.bot?.id, (id) => { if (id) void versions.load() }, { immediate: true })

/** Newest first, capped — an operator wants the recent past, and the full record is in
 *  the workbench. */
const commits = computed(() => versions.history.value.slice(0, 12))

const ORIGIN_ICON: Record<string, string> = {
  ai: 'i-lucide-sparkles',
  manual: 'i-lucide-pencil',
  amend: 'i-lucide-git-commit-horizontal'
}

/** Position since inception, so `v0` means the same commit wherever it is quoted. */
function ordinalOf(index: number): number {
  return versions.history.value.length - 1 - index
}

const commitTime = (ms: number) => new Date(ms).toLocaleString()

async function restoreCommit(id: string) {
  if (restoringId.value) return
  restoringId.value = id
  try {
    await versions.restore(id)
  } finally {
    restoringId.value = null
  }
}
</script>

<template>
  <!-- Empty state -->
  <div v-if="!bot" class="flex h-full items-center justify-center p-6 text-center">
    <p class="max-w-[15rem] text-xs text-dimmed">{{ t('bots.mc.empty.noSelection') }}</p>
  </div>

  <div v-else class="flex h-full flex-col">
    <!-- Header: title + status + enable switch -->
    <div class="flex items-start gap-2 border-b border-default px-3 py-2.5">
      <div class="min-w-0 flex-1">
        <p class="truncate text-sm font-semibold text-highlighted">{{ bot.title }}</p>
        <div class="mt-1 flex items-center gap-1.5">
          <UBadge :color="statusColor(bot.last_status)" variant="subtle" size="sm">
            {{ bot.last_status ?? t('bots.neverRun') }}
          </UBadge>
          <span v-if="bot.last_run_at" class="truncate text-[10px] text-dimmed">{{ relTime(bot.last_run_at) }}</span>
        </div>
      </div>
      <USwitch :model-value="bot.enabled" size="sm" @update:model-value="toggleEnabled" />
    </div>

    <div class="min-h-0 flex-1 overflow-y-auto">
      <!-- Health: the same line the fleet cards show — why it's paused, retrying
           or overdue, and the Resume that clears the streak. -->
      <div class="px-3 pt-3">
        <BotHealthLine :bot="bot" :resuming="resuming" @resume="resume" />
      </div>

      <!-- Config summary -->
      <dl class="flex flex-col gap-2 px-3 py-3 text-[11px]">
        <div class="flex items-center justify-between gap-2">
          <dt class="text-dimmed">{{ t('bots.mc.inspector.source') }}</dt>
          <dd class="truncate font-mono text-muted">{{ spec ? sourceSummary(spec.source) : '—' }}</dd>
        </div>
        <div class="flex items-center justify-between gap-2">
          <dt class="text-dimmed">{{ t('bots.mc.inspector.schedule') }}</dt>
          <dd class="text-muted">{{ heartbeatLabel }}</dd>
        </div>
        <div class="flex items-center justify-between gap-2">
          <dt class="text-dimmed">{{ t('bots.mc.inspector.outputs') }}</dt>
          <dd class="flex items-center gap-2">
            <span v-for="d in deliveries" :key="d" class="flex items-center gap-1 text-muted">
              <UIcon :name="DELIVERY_ICON[d]" class="size-3.5" />
              <span class="text-[10px]">{{ t(DELIVERY_LABEL[d]) }}</span>
            </span>
          </dd>
        </div>
      </dl>

      <!-- Controls -->
      <div class="flex items-center gap-1.5 px-3 pb-3">
        <UButton
          :label="t('bots.mc.controls.run')"
          icon="i-lucide-play"
          color="primary"
          variant="subtle"
          size="xs"
          :loading="busy"
          @click="runNow"
        />
        <UButton
          :label="bot.enabled ? t('bots.mc.controls.pause') : t('bots.mc.controls.resume')"
          :icon="bot.enabled ? 'i-lucide-pause' : 'i-lucide-play-circle'"
          color="neutral"
          variant="ghost"
          size="xs"
          @click="toggleEnabled"
        />
        <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="xs" square :aria-label="t('bots.mc.controls.edit')" @click="openEdit" />
        <UButton class="ml-auto" icon="i-lucide-trash-2" color="error" variant="ghost" size="xs" square :aria-label="t('bots.mc.controls.delete')" @click="remove" />
      </div>

      <p v-if="runError" class="mx-3 mb-2 truncate text-[11px] text-error" :title="runError">{{ runError }}</p>

      <!-- Run history -->
      <div class="border-t border-default px-3 py-3">
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.mc.inspector.recentRuns') }}</span>
          <span class="text-[10px] text-dimmed">{{ botRuns.length }}</span>
        </div>
        <BotRunSparkline
          v-if="botRuns.length"
          :runs="botRuns"
          :selected-run-id="activeRun?.id ?? null"
          @select="emit('update:selectedRunId', $event)"
        />
        <p v-else class="text-[11px] text-dimmed">{{ t('bots.mc.logs.noRun') }}</p>
      </div>

      <!-- Version history: what this bot has BEEN. The run history above says what it did;
           this says what it was when it did it, which is the question an operator looking
           at a bad run actually has. -->
      <div class="border-t border-default px-3 py-3">
        <div class="mb-1.5 flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.mc.inspector.history') }}</span>
          <span class="text-[10px] text-dimmed">{{ versions.history.value.length }}</span>
        </div>
        <p v-if="!commits.length" class="text-[11px] text-dimmed">{{ t('bots.mc.inspector.noHistory') }}</p>
        <ul v-else class="flex flex-col gap-0.5" data-bot-history>
          <li v-for="(c, i) in commits" :key="c.id">
            <button
              type="button"
              class="flex w-full items-center gap-1.5 rounded px-1.5 py-1 text-left transition-colors hover:bg-elevated/60 disabled:opacity-60"
              :class="c.id === versions.activeVersionId.value ? 'bg-primary/10 ring-1 ring-primary/30' : ''"
              :disabled="restoringId === c.id || c.id === versions.activeVersionId.value"
              :title="commitTime(c.createdAt)"
              @click="restoreCommit(c.id)"
            >
              <UIcon
                :name="ORIGIN_ICON[c.provenance?.origin ?? 'ai'] ?? 'i-lucide-git-commit-horizontal'"
                class="size-3 shrink-0 text-primary/70"
              />
              <span class="shrink-0 font-mono text-[10px] tabular-nums text-dimmed">v{{ ordinalOf(i) }}</span>
              <span class="min-w-0 flex-1 truncate text-[11px] text-muted">{{ c.prompt }}</span>
              <span
                v-if="c.id === versions.activeVersionId.value"
                class="shrink-0 text-[9px] font-semibold uppercase tracking-wide text-primary"
              >{{ t('bots.mc.inspector.activeCommit') }}</span>
              <UIcon
                v-else-if="restoringId === c.id"
                name="i-lucide-loader-circle"
                class="size-3 shrink-0 animate-spin text-dimmed"
              />
            </button>
          </li>
        </ul>
        <p v-if="versions.error.value" class="mt-1 truncate text-[10px] text-error">{{ versions.error.value }}</p>
      </div>

      <!-- Logs -->
      <div class="flex min-h-0 flex-col gap-1.5 border-t border-default px-3 py-3">
        <div class="flex items-center justify-between">
          <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.mc.logs.title') }}</span>
          <span v-if="activeRun" class="text-[10px] text-dimmed tabular-nums">{{ activeRun.duration_ms ?? 0 }}ms</span>
        </div>
        <BotLogsViewer :logs="activeLogs" :error="activeRun?.error" class="max-h-56" />
      </div>
    </div>

    <!-- Edit modal — reuses the existing guided form. -->
    <UiModal
      v-model:open="editOpen"
      :title="bot.title"
      :description="t('bots.builderTitle')"
      :ui="{ content: 'max-w-3xl' }"
    >
      <template #body>
        <BotGuidedForm
          expanded
          editing
          :allow-new="false"
          :builder="builder"
          :connections="cloud.connections.value"
          :saving="saving"
          :save-error="saveError"
          @patch="onPatch"
          @pick-processor="onPickProcessor"
          @toggle-delivery="onToggleDelivery"
          @save="saveEdit"
        />
      </template>
    </UiModal>
  </div>
</template>
