<script setup lang="ts">
// Header cloud-sync button: a git-like Save affordance. One icon reflects the state
// (saved / unsaved / updates-available / diverged / syncing / error); clicking opens a
// popover that lists what changed locally and offers the one action that fits —
// Save to cloud, Pull updates, or Review changes. Only rendered when signed in.
import { useI18n } from '#imports'
import { notify } from '~/utils/notify'
import type { SyncDomain } from '~/sync/domains'

const { t } = useI18n()
const sync = useSync()
const realtimeSync = sync.realtime

const open = ref(false)
const revertConfirmOpen = ref(false)
const relTick = ref(0)
let relTimer: ReturnType<typeof setInterval> | null = null
let statusTimer: ReturnType<typeof setInterval> | null = null

function startRelTimer() {
  if (relTimer) return
  relTimer = setInterval(() => { relTick.value++ }, 15_000)
}

function stopRelTimer() {
  if (!relTimer) return
  clearInterval(relTimer)
  relTimer = null
}

function startStatusPolling() {
  if (statusTimer) return
  void sync.refreshStatus()
  statusTimer = setInterval(() => void sync.refreshStatus(), 8_000)
}

function stopStatusPolling() {
  if (!statusTimer) return
  clearInterval(statusTimer)
  statusTimer = null
}

watch(open, (v) => {
  if (v) {
    startRelTimer()
    startStatusPolling()
  } else {
    stopRelTimer()
    stopStatusPolling()
  }
})

onMounted(startRelTimer)
onUnmounted(() => {
  stopRelTimer()
  stopStatusPolling()
})

const state = computed(() => sync.syncState.value)
const syncing = computed(() => sync.status.value === 'syncing')
const changed = computed(() => sync.changes.value.filter((c) => c.changed))
const realtimeOn = computed(() => realtimeSync.value)
const hasLocalChanges = computed(() => state.value === 'unsaved' || state.value === 'diverged')
const needsReview = computed(() => state.value === 'diverged')
const showManualActions = computed(() => !realtimeOn.value && hasLocalChanges.value)

// Green when saved (or realtime on); yellow when manual mode has local edits.
const view = computed(() => {
  if (state.value === 'error') {
    return { icon: 'i-lucide-cloud-alert', iconClass: 'text-error', dot: '', tip: t('header.sync.tip.error') }
  }
  if (syncing.value) {
    return {
      icon: realtimeOn.value ? 'i-lucide-cloud-check' : 'i-lucide-cloud',
      iconClass: realtimeOn.value ? 'text-success' : 'text-muted',
      dot: '',
      tip: t('header.sync.tip.syncing')
    }
  }
  if (realtimeOn.value) {
    const tip = hasLocalChanges.value
      ? t('header.sync.tip.realtimePending')
      : t('header.sync.tip.clean')
    return { icon: 'i-lucide-cloud-check', iconClass: 'text-success', dot: '', tip }
  }
  if (state.value === 'diverged') {
    return { icon: 'i-lucide-cloud-alert', iconClass: 'text-warning', dot: 'bg-warning', tip: t('header.sync.tip.diverged') }
  }
  if (state.value === 'unsaved') {
    return {
      icon: 'i-lucide-cloud-upload',
      iconClass: 'text-warning',
      dot: 'bg-warning',
      tip: t('header.sync.tip.unsaved', { n: sync.changeCount.value })
    }
  }
  if (state.value === 'updates') {
    return { icon: 'i-lucide-cloud-download', iconClass: 'text-info', dot: 'bg-info', tip: t('header.sync.tip.updates') }
  }
  return { icon: 'i-lucide-cloud-check', iconClass: 'text-success', dot: '', tip: t('header.sync.tip.clean') }
})

const DOMAIN_ICON: Record<SyncDomain, string> = {
  widgets: 'i-lucide-box',
  layout: 'i-lucide-layout-dashboard',
  settings: 'i-lucide-settings-2',
  connections: 'i-lucide-plug'
}

function domainSummary(d: { domain: SyncDomain; added: number; removed: number; modified: number }): string {
  if (d.domain === 'widgets' || d.domain === 'connections') {
    const parts: string[] = []
    if (d.added) parts.push(t('header.sync.count.added', { n: d.added }))
    if (d.modified) parts.push(t('header.sync.count.modified', { n: d.modified }))
    if (d.removed) parts.push(t('header.sync.count.removed', { n: d.removed }))
    if (parts.length) return parts.join(' · ')
  }
  return t('header.sync.count.updated')
}

function relTime(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return t('header.sync.rel.now')
  const m = Math.round(s / 60)
  if (m < 60) return t('header.sync.rel.min', { n: m })
  const h = Math.round(m / 60)
  if (h < 24) return t('header.sync.rel.hour', { n: h })
  return t('header.sync.rel.day', { n: Math.round(h / 24) })
}

const statusLabel = computed(() => {
  relTick.value
  if (syncing.value) return t('header.sync.saving')
  // Never show a stale "Saved X ago" while local edits are still pending.
  if (hasLocalChanges.value) {
    return realtimeOn.value ? t('header.sync.realtimePending') : t('header.sync.unsavedChanges')
  }
  if (state.value === 'updates') return t('header.sync.updatesAvailable')
  if (!sync.lastSyncedAt.value) return t('header.sync.never')
  return t('header.sync.savedAt', { time: relTime(sync.lastSyncedAt.value) })
})

const statusClass = computed(() => {
  if (syncing.value) return 'text-muted'
  if (state.value === 'clean') return 'text-success'
  if (hasLocalChanges.value) return 'text-warning'
  if (state.value === 'updates') return 'text-info'
  return 'text-dimmed'
})

async function save() {
  const outcome = await sync.pushNow()
  if (outcome === 'failed' || outcome === 'merge') return
  if (sync.syncState.value !== 'clean') {
    await sync.settleSyncStatus()
  }
  if (sync.syncState.value !== 'clean') return
  open.value = false
  notify({ level: 'success', title: t('header.sync.toast.savedTitle'), description: t('header.sync.toast.savedBody') })
}

async function pull() {
  open.value = false
  await sync.pullNow()
}

async function review() {
  await sync.reviewChanges()
  open.value = false
}

function requestRevert() {
  revertConfirmOpen.value = true
}

async function confirmRevert() {
  open.value = false
  await sync.revertLocalChanges()
}
</script>

<template>
  <UPopover v-if="sync.signedIn.value" v-model:open="open" :content="{ side: 'bottom', align: 'end' }">
    <UTooltip :text="view.tip">
      <div class="relative">
        <UButton
          :icon="view.icon"
          color="neutral"
          variant="ghost"
          size="sm"
          square
          :loading="syncing"
          :aria-label="view.tip"
          :class="[open ? 'bg-elevated' : '', syncing && !realtimeOn ? '' : view.iconClass]"
        />
        <span
          v-if="view.dot && !syncing"
          class="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full"
          :class="view.dot"
        />
      </div>
    </UTooltip>

    <template #content>
      <div class="flex w-80 flex-col gap-2 p-3">
        <div class="flex items-center justify-between gap-2">
          <span class="flex items-center gap-1.5 text-xs font-semibold text-highlighted">
            <UIcon name="i-lucide-cloud" class="size-3.5" :class="realtimeOn ? 'text-success' : ''" />
            {{ t('header.sync.title') }}
          </span>
          <span
            v-if="realtimeOn"
            class="sync-live-chip shrink-0"
            :class="{ 'sync-live-chip--syncing': syncing }"
          >
            <span class="sync-live-chip__orbit" aria-hidden="true" />
            <span class="sync-live-chip__core">
              <span class="sync-live-chip__ring" aria-hidden="true" />
              <span class="sync-live-chip__ring sync-live-chip__ring--delay" aria-hidden="true" />
              <span class="sync-live-chip__dot" aria-hidden="true" />
              <span class="sync-live-chip__label">{{ t('header.sync.chip.live') }}</span>
            </span>
          </span>
          <span v-else class="text-[11px]" :class="statusClass">{{ statusLabel }}</span>
        </div>

        <div class="flex items-center justify-between gap-2 rounded-md border border-default px-2 py-1.5">
          <div class="min-w-0">
            <span class="text-[11px] font-medium text-highlighted">
              {{ realtimeOn ? t('header.sync.mode.realtime') : t('header.sync.mode.manual') }}
            </span>
            <p class="text-[10px] text-dimmed">
              {{ realtimeOn ? t('header.sync.mode.realtimeHint') : t('header.sync.mode.manualHint') }}
            </p>
          </div>
          <USwitch v-model="realtimeSync" size="sm" class="shrink-0" />
        </div>

        <div v-if="state === 'clean'" class="flex items-center gap-1.5 py-1 text-xs text-dimmed">
          <UIcon name="i-lucide-check" class="size-3.5 text-success" />
          {{ t('header.sync.allSaved') }}
        </div>

        <div v-else-if="state === 'updates'" class="flex items-start gap-1.5 py-1 text-xs text-muted">
          <UIcon name="i-lucide-cloud-download" class="mt-0.5 size-3.5 shrink-0 text-info" />
          {{ t('header.sync.updatesBody') }}
        </div>

        <template v-else>
          <p
            v-if="state === 'diverged' && !realtimeOn"
            class="text-[11px] text-warning"
          >
            {{ t('header.sync.divergedBody') }}
          </p>
          <ul class="flex flex-col gap-1">
            <li
              v-for="d in changed"
              :key="d.domain"
              class="flex items-center gap-2 rounded-md px-1.5 py-1 text-xs"
            >
              <UIcon :name="DOMAIN_ICON[d.domain]" class="size-3.5 shrink-0 text-muted" />
              <span class="flex-1 text-highlighted">{{ t(`header.sync.domains.${d.domain}`) }}</span>
              <span class="shrink-0 text-[11px] text-dimmed">{{ domainSummary(d) }}</span>
            </li>
          </ul>
        </template>

        <!-- Manual mode: review only when both sides changed; save + revert always -->
        <div v-if="showManualActions" class="flex flex-wrap justify-end gap-1.5 pt-1">
          <UButton
            v-if="needsReview"
            :label="t('header.sync.review')"
            icon="i-lucide-git-merge"
            color="warning"
            variant="soft"
            size="xs"
            :loading="syncing"
            @click="review"
          />
          <UButton
            :label="t('header.sync.save')"
            icon="i-lucide-cloud-upload"
            color="primary"
            size="xs"
            :loading="syncing"
            @click="save"
          />
          <UButton
            :label="t('header.sync.revert')"
            icon="i-lucide-undo-2"
            color="neutral"
            variant="soft"
            size="xs"
            :disabled="syncing"
            @click="requestRevert"
          />
        </div>

        <!-- Cloud-ahead pull (manual mode, no local edits) -->
        <div v-else-if="state === 'updates'" class="flex justify-end pt-1">
          <UButton
            :label="t('header.sync.pull')"
            icon="i-lucide-cloud-download"
            color="info"
            size="xs"
            :loading="syncing"
            @click="pull"
          />
        </div>
      </div>
    </template>
  </UPopover>

  <UiConfirmModal
    v-model:open="revertConfirmOpen"
    :title="t('header.sync.revertConfirm.title')"
    :description="t('header.sync.revertConfirm.description')"
    :confirm-label="t('header.sync.revertConfirm.confirm')"
    confirm-color="warning"
    confirm-icon="i-lucide-undo-2"
    :cancel-label="t('header.sync.revertConfirm.cancel')"
    @confirm="confirmRevert"
  />
</template>

<style scoped>
.sync-live-chip {
  --sync-live-angle: 0deg;
  position: relative;
  display: inline-flex;
  border-radius: 9999px;
  isolation: isolate;
}

.sync-live-chip__orbit {
  position: absolute;
  inset: -1px;
  border-radius: inherit;
  background: conic-gradient(
    from var(--sync-live-angle),
    transparent 0deg,
    color-mix(in oklch, var(--ui-success) 8%, transparent) 70deg,
    color-mix(in oklch, var(--ui-success) 55%, white) 120deg,
    color-mix(in oklch, var(--ui-success) 8%, transparent) 200deg,
    transparent 360deg
  );
  opacity: 0.55;
  animation: sync-live-orbit 3.6s linear infinite;
  pointer-events: none;
}

.sync-live-chip__core {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  padding: 0.1rem 0.45rem 0.1rem 0.35rem;
  border-radius: inherit;
  background: color-mix(in oklch, var(--ui-success) 14%, var(--ui-bg));
  border: 1px solid color-mix(in oklch, var(--ui-success) 28%, transparent);
  font-size: 9px;
  font-weight: 700;
  letter-spacing: 0.14em;
  color: var(--ui-success);
  line-height: 1.2;
}

.sync-live-chip__dot {
  position: relative;
  z-index: 1;
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ui-success);
  box-shadow: 0 0 8px color-mix(in oklch, var(--ui-success) 75%, transparent);
  animation: sync-live-dot-breathe 2.2s ease-in-out infinite;
}

.sync-live-chip__label {
  position: relative;
  z-index: 1;
}

.sync-live-chip__ring {
  position: absolute;
  left: 0.42rem;
  top: 50%;
  width: 5px;
  height: 5px;
  margin: -2.5px 0 0;
  border-radius: 50%;
  border: 1px solid color-mix(in oklch, var(--ui-success) 55%, transparent);
  pointer-events: none;
  opacity: 0;
  animation: sync-live-ring 2.6s cubic-bezier(0.22, 1, 0.36, 1) infinite;
}

.sync-live-chip__ring--delay {
  animation-delay: 1.3s;
}

.sync-live-chip--syncing .sync-live-chip__orbit {
  animation-duration: 1.6s;
  opacity: 0.85;
}

.sync-live-chip--syncing .sync-live-chip__ring {
  animation-duration: 1.5s;
}

@keyframes sync-live-orbit {
  to { --sync-live-angle: 360deg; }
}

@keyframes sync-live-ring {
  0% {
    transform: scale(1);
    opacity: 0.65;
  }
  75% {
    opacity: 0.12;
  }
  100% {
    transform: scale(4.2);
    opacity: 0;
  }
}

@keyframes sync-live-dot-breathe {
  0%, 100% {
    opacity: 1;
    transform: scale(1);
  }
  50% {
    opacity: 0.88;
    transform: scale(0.9);
  }
}

@property --sync-live-angle {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}

@media (prefers-reduced-motion: reduce) {
  .sync-live-chip__orbit,
  .sync-live-chip__ring,
  .sync-live-chip__dot {
    animation: none !important;
  }
}
</style>
