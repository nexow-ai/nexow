<script setup lang="ts">
// The deployment's one-line truth and the actions that change it: a state dot, which
// version is deployed versus which is active, when, and the error when there is one.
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
}>()

const emit = defineEmits<{
  deploy: []
  undeploy: []
  pause: [paused: boolean]
  setTarget: [target: WidgetAppTarget]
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

const dotClass = computed(() => {
  switch (props.status) {
    case 'live': return 'bg-success'
    case 'deploying': return 'bg-warning animate-pulse'
    case 'error': return 'bg-error'
    case 'paused': return 'bg-neutral-400'
    default: return 'bg-neutral-500/50'
  }
})

const statusLabel = computed(() => t(`widget.app.status.${props.status}`))

const deployedOrdinal = computed(() => (props.own?.version_id ? props.ordinals[props.own.version_id] ?? null : null))
const activeOrdinal = computed(() => (props.activeVersionId ? props.ordinals[props.activeVersionId] ?? null : null))
/** The deployed build is not the one the editor would run — a Redeploy is due. */
const behind = computed(() => hasOwn.value && !!props.own?.version_id && !!props.activeVersionId && props.own.version_id !== props.activeVersionId)

const deployedAt = computed(() =>
  props.own?.deployed_at ? formatRelativeTime(props.own.deployed_at, now.value, { now: t('widget.app.health.due') }) : ''
)

const errorText = computed(() => props.error ?? (ownState.value === 'error' ? props.own?.status_error ?? null : null))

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
  <div class="app-deploy-status flex flex-col gap-2 rounded-lg border border-default p-2" :data-status="status">
    <div class="flex flex-wrap items-center gap-2">
      <span class="flex items-center gap-1.5">
        <span class="size-2 shrink-0 rounded-full" :class="dotClass" aria-hidden="true" />
        <span class="text-xs font-medium text-highlighted">{{ statusLabel }}</span>
      </span>
      <span v-if="hasOwn && (deployedOrdinal !== null || activeOrdinal !== null)" class="text-[11px] text-dimmed">
        <span v-if="deployedOrdinal !== null">{{ t('widget.app.deployed', { n: deployedOrdinal }) }}</span>
        <span v-if="deployedOrdinal !== null && activeOrdinal !== null"> · </span>
        <span v-if="activeOrdinal !== null">{{ t('widget.app.active', { n: activeOrdinal }) }}</span>
      </span>
      <UBadge v-if="behind" size="sm" color="warning" variant="subtle" :label="t('widget.app.behind')" />
      <span v-if="deployedAt" class="text-[11px] text-dimmed">{{ t('widget.app.deployedAt', { when: deployedAt }) }}</span>

      <div class="ml-auto flex flex-wrap items-center gap-1">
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
    </div>

    <p v-if="!hasOwn && loaded" class="text-[11px] text-muted">{{ t('widget.app.notDeployedHint') }}</p>
    <p v-if="errorText" class="max-h-32 overflow-y-auto whitespace-pre-wrap break-words font-mono text-[11px] text-error">{{ errorText }}</p>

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
