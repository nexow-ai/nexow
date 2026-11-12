<script setup lang="ts">
// The deployment's one-line truth and the actions that change it: a state icon, which
// version is deployed versus which is active, when, and the error when there is one.
// A first status read that failed says so (with Retry) instead of reading as "not
// deployed" — that used to offer a Deploy button for an app that was live.
// Undeploy asks first (jobs stop, routes go dark). The target switch — the author's
// canonical deployment versus "run my own copy" — appears only on an INSTALLED copy
// whose viewer is not the lineage owner: for the owner the two are the same thing.
import type { CanonicalDeployment, OwnDeployment } from '~/widgets/apps/api'
import type { WidgetAppStatusState, WidgetAppTarget } from '~/widgets/apps/record'
import { formatRelativeTime } from '~/utils/relativeTime'

const props = defineProps<{
  status: WidgetAppStatusState
  own: OwnDeployment | null
  canonical: CanonicalDeployment | null
  target: WidgetAppTarget
  activeVersionId: string | null
  /** version id → ordinal, as the rail numbers them. */
  ordinals: Record<string, number>
  canSwitchTarget: boolean
  busy: string | null
  error: string | null
  loaded: boolean
  /** A status read is in flight (spins the refresh button). */
  loading?: boolean
  /** The live channel is joined — changes arrive without a refresh. */
  live?: boolean
}>()

const emit = defineEmits<{
  deploy: []
  undeploy: []
  pause: [paused: boolean]
  setTarget: [target: WidgetAppTarget]
  refresh: []
}>()

const { t } = useI18n({ useScope: 'global' })
const now = useNowTick()

const confirming = ref(false)

/** The deployment the buttons act on is always the viewer's OWN one. */
const hasOwn = computed(() => !!props.own && props.own.status !== 'removed')

const ownState = computed(() => {
  switch (props.own?.status) {
    case 'active': return 'live'
    case 'deploying': return 'deploying'
    case 'failed': return 'error'
    case 'paused': return 'paused'
    default: return 'none'
  }
})

/** Never read anything: the first status read failed. Nothing below it is known. */
const loadFailed = computed(() => !props.loaded && !!props.error)

const tone = computed(() => {
  if (loadFailed.value) return { icon: 'i-lucide-cloud-alert', box: 'bg-error/10 text-error', border: 'border-error/40' }
  switch (props.status) {
    case 'live': return { icon: 'i-lucide-circle-check', box: 'bg-success/10 text-success', border: 'border-success/30' }
    case 'deploying': return { icon: 'i-lucide-loader-circle', box: 'bg-warning/10 text-warning', border: 'border-warning/40', spin: true }
    case 'error': return { icon: 'i-lucide-circle-alert', box: 'bg-error/10 text-error', border: 'border-error/40' }
    case 'paused': return { icon: 'i-lucide-circle-pause', box: 'bg-elevated text-muted', border: 'border-default' }
    default: return { icon: 'i-lucide-cloud-upload', box: 'bg-primary/10 text-primary', border: 'border-default' }
  }
})

const statusLabel = computed(() => (loadFailed.value ? t('widget.app.loadFailed') : t(`widget.app.status.${props.status}`)))

const deployedOrdinal = computed(() => (props.own?.version_id ? props.ordinals[props.own.version_id] ?? null : null))
const activeOrdinal = computed(() => (props.activeVersionId ? props.ordinals[props.activeVersionId] ?? null : null))
/** The deployed build is not the one the editor would run — a Redeploy is due. */
const behind = computed(() => hasOwn.value && !!props.own?.version_id && !!props.activeVersionId && props.own.version_id !== props.activeVersionId)

const deployedAt = computed(() =>
  props.own?.deployed_at ? formatRelativeTime(props.own.deployed_at, now.value, { now: t('widget.app.health.due') }) : ''
)

const errorText = computed(() => props.error ?? (ownState.value === 'error' ? props.own?.status_error ?? null : null))
const versionLine = computed(() => hasOwn.value && (deployedOrdinal.value !== null || activeOrdinal.value !== null || !!deployedAt.value))

const targetItems = computed(() => [
  { label: t('widget.app.target.canonical'), value: 'canonical' },
  { label: t('widget.app.target.own'), value: 'own' }
])

function onUndeployConfirmed() {
  confirming.value = false
  emit('undeploy')
}
</script>

<template>
  <div
    class="app-deploy-status flex flex-col gap-2 rounded-lg border bg-default/60 p-2.5"
    :class="tone.border"
    :data-status="loadFailed ? 'unknown' : status"
  >
    <div class="flex items-start gap-2.5">
      <span class="grid size-8 shrink-0 place-items-center rounded-md" :class="tone.box" aria-hidden="true">
        <UIcon :name="tone.icon" class="size-4" :class="tone.spin && 'animate-spin'" />
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-1.5">
          <span class="text-sm font-semibold text-highlighted">{{ statusLabel }}</span>
          <UBadge v-if="behind" size="sm" color="warning" variant="subtle" :label="t('widget.app.behind')" />
        </div>
        <p v-if="versionLine" class="text-[11px] text-dimmed">
          <span v-if="deployedOrdinal !== null">{{ t('widget.app.deployed', { n: deployedOrdinal }) }}</span>
          <span v-if="deployedOrdinal !== null && activeOrdinal !== null"> · </span>
          <span v-if="activeOrdinal !== null">{{ t('widget.app.active', { n: activeOrdinal }) }}</span>
          <span v-if="deployedAt && (deployedOrdinal !== null || activeOrdinal !== null)"> · </span>
          <span v-if="deployedAt">{{ t('widget.app.deployedAt', { when: deployedAt }) }}</span>
        </p>
        <p v-else-if="!hasOwn && loaded" class="text-[11px] text-muted">{{ t('widget.app.notDeployedHint') }}</p>
      </div>
      <div class="flex shrink-0 items-center gap-1.5">
        <span v-if="live" class="app-live flex items-center gap-1 text-[10px] font-medium text-success" :title="t('widget.app.liveHint')">
          <span class="size-1.5 animate-pulse rounded-full bg-success" aria-hidden="true" />
          {{ t('widget.app.data.live') }}
        </span>
        <UTooltip :text="t('widget.app.refresh')">
          <UButton
            size="xs"
            color="neutral"
            variant="ghost"
            square
            icon="i-lucide-refresh-cw"
            :class="loading && 'app-refreshing'"
            :aria-label="t('widget.app.refresh')"
            :disabled="loading"
            @click="emit('refresh')"
          />
        </UTooltip>
      </div>
    </div>

    <div v-if="!loadFailed" class="flex flex-wrap items-center gap-1">
      <UButton
        v-if="!hasOwn"
        size="xs"
        color="primary"
        icon="i-lucide-rocket"
        :label="t('widget.app.deploy')"
        :loading="busy === 'deploy'"
        :disabled="!!busy || !loaded"
        @click="emit('deploy')"
      />
      <template v-else>
        <UButton
          size="xs"
          :color="behind ? 'primary' : 'neutral'"
          :variant="behind ? 'solid' : 'soft'"
          icon="i-lucide-rocket"
          :label="t('widget.app.redeploy')"
          :loading="busy === 'deploy'"
          :disabled="!!busy"
          @click="emit('deploy')"
        />
        <UButton
          v-if="own?.status === 'paused'"
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-play"
          :label="t('widget.app.resume')"
          :loading="busy === 'pause'"
          :disabled="!!busy"
          @click="emit('pause', false)"
        />
        <UButton
          v-else-if="own?.status === 'active'"
          size="xs"
          color="neutral"
          variant="soft"
          icon="i-lucide-pause"
          :label="t('widget.app.pause')"
          :loading="busy === 'pause'"
          :disabled="!!busy"
          @click="emit('pause', true)"
        />
        <UButton
          class="ml-auto"
          size="xs"
          color="error"
          variant="ghost"
          icon="i-lucide-power-off"
          :label="t('widget.app.undeploy')"
          :loading="busy === 'undeploy'"
          :disabled="!!busy"
          @click="confirming = true"
        />
      </template>
    </div>

    <div
      v-if="errorText"
      class="app-deploy-error flex items-start gap-2 rounded-md border border-error/30 bg-error/5 p-2"
      role="alert"
    >
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-3.5 shrink-0 text-error" />
      <p class="max-h-32 min-w-0 flex-1 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-error">{{ errorText }}</p>
      <UButton
        v-if="loadFailed"
        size="xs"
        color="neutral"
        variant="soft"
        icon="i-lucide-rotate-ccw"
        :label="t('widget.app.retry')"
        :loading="loading"
        @click="emit('refresh')"
      />
    </div>

    <div v-if="canSwitchTarget" class="flex flex-wrap items-center gap-2 border-t border-default pt-2">
      <span class="text-[11px] text-muted">{{ t('widget.app.target.label') }}</span>
      <USelect
        :model-value="target"
        :items="targetItems"
        size="xs"
        class="w-48"
        :aria-label="t('widget.app.target.label')"
        @update:model-value="(v: string) => emit('setTarget', v as WidgetAppTarget)"
      />
      <span v-if="target === 'own'" class="basis-full text-[10px] text-dimmed">{{ t('widget.app.target.ownHint') }}</span>
    </div>

    <UiConfirmModal
      :open="confirming"
      :title="t('widget.app.undeployConfirm')"
      :description="t('widget.app.undeployDescription')"
      :confirm-label="t('widget.app.undeploy')"
      confirm-color="error"
      confirm-icon="i-lucide-power-off"
      :cancel-label="t('widget.cancel')"
      @update:open="(open: boolean) => { confirming = open }"
      @confirm="onUndeployConfirmed"
    />
  </div>
</template>

<style scoped>
.app-refreshing :deep(.iconify),
.app-refreshing :deep(span[class*='i-lucide']) {
  animation: app-refresh-spin 0.8s linear infinite;
}

@keyframes app-refresh-spin {
  to {
    transform: rotate(360deg);
  }
}

@media (prefers-reduced-motion: reduce) {
  .app-refreshing :deep(.iconify),
  .app-refreshing :deep(span[class*='i-lucide']) {
    animation: none;
  }
}
</style>
