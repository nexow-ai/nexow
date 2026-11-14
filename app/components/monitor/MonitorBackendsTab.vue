<script setup lang="ts">
// Settings → Performance → Backends: the fleet view over every widget backend the signed-in account
// has deployed — what took over from the Bots panel's Mission Control.
//
//   Stat bar — live / paused / failing deployments, then today's metered totals
//     (job runs, errors, AI tokens) from widget_app_usage.
//   Attention banner — the fleet's attention count (fleetNeedsAttention: botHealth per
//     job, judged through its deployment); clicking it filters the list and the runs.
//   Deployments — one card per backend: status dot, the widget's canvas title (or the
//     manifest name), last run, an AppJobHealthLine per job, and Open, which reveals
//     the widget the way `?widget=<id>` does and lands it on its Backend tab. A backend
//     whose widget is on no screen (removed, kept only in the library) also gets
//     Undeploy: there is no Backend tab to reach it from.
//   Recent runs — the last 50 across the fleet, reusing the Backend tab's AppRunsList
//     with each run's backend named.
//
// Data and live refresh are useWidgetAppFleet's (one Realtime channel while this tab is
// mounted). Container queries, not viewport breakpoints: this lives in a narrow side
// panel (Settings) that can also be maximised.
import { botHealth } from '~/widgets/apps/health'
import { deploymentAttention, deploymentNeedsAttention, fleetStats, jobHealthInput } from '~/widgets/apps/fleet'
import type { AppRunRow } from '~/widgets/apps/api'
import { listWidgetLocations, type WidgetLocation } from '~/monitor/breakdown'
import { formatCount } from '~/widgets/stats/chartMath'
import { formatRelativeTime } from '~/utils/relativeTime'
import { notify } from '~/utils/notify'
import { useWidgetAppFleet, type FleetDeployment, type FleetJob, type FleetRun } from '~/composables/widgets/useWidgetAppFleet'
import { useWidgetEditorTab } from '~/composables/widgets/useWidgetEditorTab'
import { useWidgetView } from '~/composables/widgets/useWidgetView'

const { t } = useI18n({ useScope: 'global' })
const fleet = useWidgetAppFleet()
const dashboards = useDashboards()
const editorTabs = useWidgetEditorTab()
const widgetView = useWidgetView()
const { isPhone } = usePanelBehavior()
const { monitorOpen } = useMonitorPanel()
const now = useNowTick()

// ---- titles ------------------------------------------------------------------

const locations = computed(() => {
  const map = new Map<string, WidgetLocation>()
  for (const loc of listWidgetLocations(dashboards.workspaces.value ?? [])) map.set(loc.widgetId, loc)
  return map
})

function manifestName(d: FleetDeployment): string {
  const name = (d.manifest as { name?: unknown } | null)?.name
  return typeof name === 'string' && name.trim() ? name.trim() : d.slug
}

/** The name the owner knows it by: the widget's title on the canvas, else the app's own. */
function titleOf(d: FleetDeployment): string {
  const loc = d.widget_id ? locations.value.get(d.widget_id) : undefined
  return loc?.title?.trim() || manifestName(d)
}

const titleById = computed(() => {
  const map = new Map<string, string>()
  for (const d of fleet.deployments.value) map.set(d.id, titleOf(d))
  return map
})

// ---- attention + stats ----------------------------------------------------------

function jobsOf(d: FleetDeployment): FleetJob[] {
  return fleet.jobsByDeployment.value[d.id] ?? []
}

const attentionIds = computed(() => {
  const ids = new Set<string>()
  for (const d of fleet.deployments.value) {
    if (deploymentAttention(d, jobsOf(d), now.value)) ids.add(d.id)
  }
  return ids
})

const attentionOnly = ref(false)
// Nothing left to look at: drop the filter instead of showing an empty list under it.
watch(() => fleet.needsAttention.value, (n) => { if (n === 0) attentionOnly.value = false })

const stats = computed(() =>
  fleetStats(fleet.deployments.value, fleet.jobsByDeployment.value, fleet.usageToday.value, now.value)
)

const statTiles = computed(() => {
  const s = stats.value
  return [
    { id: 'live', label: t('monitor.backends.stats.live'), value: formatCount(s.live), dot: 'bg-success' },
    { id: 'paused', label: t('monitor.backends.stats.paused'), value: formatCount(s.paused), dot: 'bg-neutral-400' },
    { id: 'failing', label: t('monitor.backends.stats.failing'), value: formatCount(s.failing), dot: 'bg-error', warn: s.failing > 0 },
    { id: 'jobsToday', label: t('monitor.backends.stats.jobsToday'), value: formatCount(s.jobsToday) },
    { id: 'errorsToday', label: t('monitor.backends.stats.errorsToday'), value: formatCount(s.errorsToday), warn: s.errorsToday > 0 },
    { id: 'aiTokensToday', label: t('monitor.backends.stats.aiTokensToday'), value: formatCount(s.aiTokensToday) }
  ]
})

// ---- the list -------------------------------------------------------------------

const visibleDeployments = computed(() => {
  const ids = attentionIds.value
  const list = attentionOnly.value
    ? fleet.deployments.value.filter((d) => ids.has(d.id))
    : [...fleet.deployments.value]
  return list.sort((a, b) => {
    const att = Number(ids.has(b.id)) - Number(ids.has(a.id))
    if (att) return att
    return (titleById.value.get(a.id) ?? '').localeCompare(titleById.value.get(b.id) ?? '')
  })
})

const visibleRuns = computed<FleetRun[]>(() => {
  if (!attentionOnly.value) return fleet.runs.value
  const ids = attentionIds.value
  return fleet.runs.value.filter((r) => ids.has(r.deployment_id))
})

function runSource(run: AppRunRow): string | null {
  return titleById.value.get((run as FleetRun).deployment_id) ?? null
}

const STATUS_KEY: Record<string, string> = {
  active: 'live',
  deploying: 'deploying',
  failed: 'failed',
  paused: 'paused'
}

function statusLabel(d: FleetDeployment): string {
  if (d.status === 'paused' && d.pause_reason) return t(`monitor.backends.pauseReason.${d.pause_reason}`)
  return t(`widget.app.status.${STATUS_KEY[d.status] ?? 'none'}`)
}

function dotClass(d: FleetDeployment): string {
  switch (d.status) {
    case 'failed': return 'bg-error'
    case 'paused': return deploymentNeedsAttention(d) ? 'bg-error' : 'bg-neutral-400'
    case 'deploying': return 'bg-warning'
    case 'active': return attentionIds.value.has(d.id) ? 'bg-warning' : 'bg-success'
    default: return 'bg-neutral-500/50'
  }
}

function metaLine(d: FleetDeployment): string {
  const parts = [statusLabel(d)]
  const last = formatRelativeTime(d.last_run_at, now.value, { now: t('monitor.now') })
  parts.push(last ? t('monitor.backends.lastRun', { time: last }) : t('monitor.backends.neverRun'))
  const n = jobsOf(d).length
  if (n) parts.push(t('monitor.backends.jobs', { n }, n))
  return parts.join(' · ')
}

function whereLine(d: FleetDeployment): string {
  const loc = d.widget_id ? locations.value.get(d.widget_id) : undefined
  if (!d.widget_id) return t('monitor.backends.noWidget')
  if (!loc) return t('monitor.backends.offCanvas')
  return t('monitor.backends.onScreen', { screen: loc.screenName, workspace: loc.workspaceName })
}

/** Each job with the health it is judged by — through its deployment (fleet.ts). */
function jobRows(d: FleetDeployment) {
  return jobsOf(d)
    .map((job) => {
      const input = jobHealthInput(job, d)
      return { job, input, health: botHealth(input, now.value) }
    })
    .filter((row) => !attentionOnly.value || row.health.needsAttention || row.health.state === 'running')
}

// ---- Open ---------------------------------------------------------------------------

const opening = ref<string | null>(null)

/**
 * Reveal the widget and land it on its Backend tab. The reveal is the `?widget=<id>`
 * deep link's own (useDashboards.placeOwnWidget: jump to the screen holding it, or put
 * an off-canvas widget on this one); a hidden box is unhidden first, as the Library's
 * locate does — there would be nothing to show otherwise.
 */
async function openDeployment(d: FleetDeployment): Promise<void> {
  const widgetId = d.widget_id
  if (!widgetId || opening.value) return
  opening.value = d.id
  try {
    const loc = locations.value.get(widgetId)
    if (loc?.hidden) dashboards.toggleWidgetHidden(loc.screenId, widgetId)
    const outcome = await dashboards.placeOwnWidget(widgetId)
    if (outcome === 'missing' || outcome === 'blocked') {
      notify({
        level: 'warn',
        source: 'widget-apps',
        record: false,
        title: t(outcome === 'missing' ? 'monitor.backends.openMissing' : 'monitor.backends.openBlocked')
      })
      return
    }
    // open() toggles back to the running widget when the tab is already showing; Open
    // must only ever land ON the Backend tab.
    if (!(widgetView.get(widgetId) === 'prompt' && editorTabs.get(widgetId) === 'backend')) {
      editorTabs.open(widgetId, 'backend')
    }
    // On a phone the panel covers the canvas: get out of the way of what was just opened
    // (closes Settings, since that is the panel showing this tab).
    if (isPhone.value) monitorOpen.value = false
  } finally {
    opening.value = null
  }
}

// ---- Undeploy (backends whose widget is on no screen) --------------------------------

/** No screen shows this backend's widget, so its Backend tab (and its Undeploy) is out of reach. */
function offScreen(d: FleetDeployment): boolean {
  return !d.widget_id || !locations.value.has(d.widget_id)
}

const undeploying = ref<FleetDeployment | null>(null)

async function confirmUndeploy(): Promise<void> {
  const d = undeploying.value
  undeploying.value = null
  if (d) await fleet.undeploy(d.id)
}

const showEmpty = computed(() => fleet.loaded.value && !fleet.error.value && !fleet.deployments.value.length)
const showLoading = computed(() => !fleet.loaded.value && !fleet.error.value)
</script>

<template>
  <div class="monitor-backends @container/backends flex min-h-0 min-w-0 flex-col gap-3 overflow-x-hidden overflow-y-auto p-3">
    <div class="flex items-center justify-between gap-2">
      <span class="flex min-w-0 items-center gap-1">
        <span class="text-xs font-medium text-highlighted">{{ t('monitor.backends.title') }}</span>
        <MonitorHint :text="t('monitor.backends.blurb')" />
      </span>
      <UButton
        icon="i-lucide-refresh-cw"
        color="neutral"
        variant="ghost"
        size="xs"
        square
        class="backends-refresh"
        :loading="fleet.loading.value"
        :aria-label="t('monitor.backends.refresh')"
        @click="fleet.refresh()"
      />
    </div>

    <p v-if="fleet.error.value" class="backends-error flex items-center gap-2 rounded-lg border border-error/40 bg-error/5 px-2.5 py-1.5 text-[11px] text-error">
      <UIcon name="i-lucide-circle-alert" class="size-3.5 shrink-0" />
      <span class="min-w-0 flex-1 truncate" :title="fleet.error.value">{{ t('monitor.backends.loadError', { error: fleet.error.value }) }}</span>
      <UButton size="xs" color="error" variant="soft" :label="t('monitor.backends.retry')" @click="fleet.refresh()" />
    </p>

    <p v-if="showLoading" class="backends-loading text-[11px] text-dimmed">{{ t('monitor.backends.loading') }}</p>

    <div v-else-if="showEmpty" class="backends-empty flex flex-col items-center gap-1.5 rounded-lg border border-dashed border-default px-4 py-6 text-center">
      <UIcon name="i-lucide-server" class="size-5 text-dimmed" />
      <p class="text-xs text-highlighted">{{ t('monitor.backends.empty') }}</p>
      <p class="max-w-xs text-[11px] leading-snug text-dimmed">{{ t('monitor.backends.emptyHint') }}</p>
    </div>

    <template v-else-if="fleet.deployments.value.length">
      <!-- Stat bar -->
      <section class="backends-stats grid grid-cols-3 gap-1.5 @lg/backends:grid-cols-6" :aria-label="t('monitor.backends.statsLabel')">
        <div
          v-for="tile in statTiles"
          :key="tile.id"
          class="backends-stat flex min-w-0 flex-col gap-0.5 rounded-lg border px-2 py-1.5"
          :class="tile.warn ? 'border-error/40 bg-error/5' : 'border-default'"
          :data-stat="tile.id"
        >
          <span class="flex min-w-0 items-center gap-1 text-[10px] text-muted">
            <span v-if="tile.dot" class="size-1.5 shrink-0 rounded-full" :class="tile.dot" aria-hidden="true" />
            <span class="truncate">{{ tile.label }}</span>
          </span>
          <span class="backends-stat-value text-base font-semibold leading-tight tabular-nums text-highlighted">{{ tile.value }}</span>
        </div>
      </section>
      <p class="-mt-2 px-0.5 text-[10px] text-dimmed">{{ t('monitor.backends.stats.todayHint') }}</p>

      <!-- Needs attention -->
      <button
        v-if="fleet.needsAttention.value > 0"
        type="button"
        class="backends-attention flex w-full min-w-0 items-center gap-2 rounded-lg border border-warning/40 bg-warning/5 px-2.5 py-1.5 text-left text-[11px] hover:bg-warning/10"
        :aria-pressed="attentionOnly"
        @click="attentionOnly = !attentionOnly"
      >
        <UIcon name="i-lucide-triangle-alert" class="size-3.5 shrink-0 text-warning" />
        <span class="min-w-0 flex-1 truncate text-highlighted">
          {{ t('monitor.backends.attention', { n: fleet.needsAttention.value }, fleet.needsAttention.value) }}
        </span>
        <span class="shrink-0 font-medium text-warning">
          {{ attentionOnly ? t('monitor.backends.showAll') : t('monitor.backends.showAttention') }}
        </span>
      </button>

      <!-- Deployments -->
      <section class="flex flex-col gap-1.5">
        <h3 class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ t('monitor.backends.list') }}</h3>
        <article
          v-for="d in visibleDeployments"
          :key="d.id"
          class="backend-row flex min-w-0 flex-col gap-1.5 rounded-lg border px-2.5 py-2"
          :class="attentionIds.has(d.id) ? 'border-warning/40' : 'border-default'"
          :data-deployment="d.id"
          :data-status="d.status"
          :data-attention="attentionIds.has(d.id) ? 'true' : 'false'"
        >
          <div class="flex min-w-0 items-center gap-2">
            <span class="backend-dot size-2 shrink-0 rounded-full" :class="dotClass(d)" aria-hidden="true" />
            <div class="min-w-0 flex-1">
              <p class="backend-title truncate text-xs font-medium text-highlighted" :title="titleById.get(d.id)">{{ titleById.get(d.id) }}</p>
              <p class="truncate text-[10px] text-dimmed">{{ metaLine(d) }}</p>
              <p class="hidden truncate text-[10px] text-dimmed @xs/backends:block">
                <span class="font-mono">{{ d.slug }}</span> · {{ whereLine(d) }}
              </p>
            </div>
            <UButton
              size="xs"
              color="neutral"
              variant="soft"
              icon="i-lucide-server"
              class="backend-open shrink-0"
              :label="t('monitor.backends.open')"
              :aria-label="t('monitor.backends.openAria', { name: titleById.get(d.id) ?? d.slug })"
              :disabled="!d.widget_id"
              :loading="opening === d.id"
              @click="openDeployment(d)"
            />
            <UButton
              v-if="offScreen(d)"
              size="xs"
              color="error"
              variant="ghost"
              icon="i-lucide-power-off"
              class="backend-undeploy shrink-0"
              :aria-label="t('monitor.backends.undeployAria', { name: titleById.get(d.id) ?? d.slug })"
              :title="t('widget.app.undeploy')"
              :loading="fleet.busy.value === d.id"
              :disabled="!!fleet.busy.value"
              @click="undeploying = d"
            />
          </div>
          <p
            v-if="d.status === 'failed' && d.status_error"
            class="truncate pl-4 font-mono text-[10px] text-error"
            :title="d.status_error"
          >{{ d.status_error }}</p>
          <div v-if="jobRows(d).length" class="flex flex-col gap-1 pl-4">
            <div v-for="row in jobRows(d)" :key="row.job.name" class="backend-job flex min-w-0 items-start gap-1.5" :data-job="row.job.name">
              <span class="w-16 shrink-0 truncate pt-px font-mono text-[10px] text-muted" :title="row.job.name">{{ row.job.name }}</span>
              <span v-if="row.health.state === 'paused'" class="min-w-0 flex-1 truncate text-[11px] text-dimmed">{{ t('widget.app.status.paused') }}</span>
              <WidgetsAppJobHealthLine
                v-else
                class="min-w-0 flex-1"
                :job="row.input"
                :attention-only="attentionOnly"
                :resuming="fleet.busy.value === d.id"
                @resume="fleet.resume(d.id)"
              />
            </div>
          </div>
        </article>
      </section>

      <!-- Recent runs across the fleet -->
      <WidgetsAppRunsList :runs="visibleRuns" :title="t('monitor.backends.runs')" :source="runSource" />
    </template>

    <UiConfirmModal
      :open="!!undeploying"
      :title="t('monitor.backends.undeployConfirm', { name: undeploying ? (titleById.get(undeploying.id) ?? undeploying.slug) : '' })"
      :description="t('monitor.backends.undeployDescription')"
      :confirm-label="t('widget.app.undeploy')"
      confirm-color="error"
      confirm-icon="i-lucide-power-off"
      :cancel-label="t('widget.cancel')"
      @update:open="(open: boolean) => { if (!open) undeploying = null }"
      @confirm="confirmUndeploy"
    />
  </div>
</template>
