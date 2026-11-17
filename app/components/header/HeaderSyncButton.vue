<script setup lang="ts">
// Header cloud-status indicator. Replication is continuous now — there is no
// Save/Pull/Review; the icon reflects the live feed + outbox state
// (live / syncing / offline) and the popover shows the detail plus a manual
// "retry now" when delivery is stuck. In privacy mode (storage_mode 'local')
// it becomes a local-only badge instead.
import { useI18n } from '#imports'
import { storageModeRef } from '~/sync/mode'
import { feedStatus, cloudSyncSummary } from '~/sync/replicator'
import { outboxStatus, outboxError, outboxJournalHealth, flushOutbox } from '~/sync/outbox'

const { t } = useI18n({ useScope: 'global' })

const open = ref(false)
const retrying = ref(false)

const mode = storageModeRef()
const localOnly = computed(() => mode.value === 'local')

// cloudSyncSummary() derives from two refs (feed + outbox status); touching them
// here makes the dependency explicit so the computed stays live.
const summary = computed(() => {
  void feedStatus().value
  void outboxStatus().value
  return cloudSyncSummary()
})
const errorDetail = computed(() => outboxError().value)
// The crash-safety journal could not be written anywhere: unsent changes die with the tab.
const journalUnsafe = computed(() => !localOnly.value && outboxJournalHealth().value === 'unsafe')
const syncing = computed(() => !localOnly.value && summary.value === 'syncing')
const offline = computed(() => !localOnly.value && summary.value === 'offline')
const live = computed(() => !localOnly.value && summary.value === 'live')

const view = computed(() => {
  if (localOnly.value) {
    return { icon: 'i-lucide-hard-drive', iconClass: 'text-muted', tip: t('header.sync.local.tip') }
  }
  switch (summary.value) {
    case 'live':
      return { icon: 'i-lucide-cloud-check', iconClass: 'text-success', tip: t('header.sync.state.liveTip') }
    case 'syncing':
      return { icon: 'i-lucide-cloud', iconClass: 'text-muted', tip: t('header.sync.tip.syncing') }
    case 'offline':
      return { icon: 'i-lucide-cloud-off', iconClass: 'text-warning', tip: t('header.sync.state.offlineTip') }
    default:
      return { icon: 'i-lucide-cloud', iconClass: 'text-dimmed', tip: t('header.sync.state.offTip') }
  }
})

const statusLabel = computed(() => {
  if (localOnly.value) return t('header.sync.local.badge')
  switch (summary.value) {
    case 'live': return t('header.sync.state.live')
    case 'syncing': return t('header.sync.state.syncing')
    case 'offline': return t('header.sync.state.offline')
    default: return t('header.sync.state.off')
  }
})

const statusBody = computed(() => {
  if (localOnly.value) return t('header.sync.local.body')
  switch (summary.value) {
    case 'live': return t('header.sync.state.liveBody')
    case 'syncing': return t('header.sync.state.syncingBody')
    case 'offline': return t('header.sync.state.offlineBody')
    default: return t('header.sync.state.offBody')
  }
})

async function retry() {
  if (retrying.value) return
  retrying.value = true
  try {
    await flushOutbox()
  } finally {
    retrying.value = false
  }
}
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: 'bottom', align: 'end' }">
    <UTooltip :text="view.tip">
      <div class="relative">
        <UButton
          :icon="view.icon"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="view.tip"
          :class="['!p-0.5', open ? 'bg-elevated' : '', view.iconClass]"
        />
        <span
          v-if="offline"
          class="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full bg-warning"
        />
      </div>
    </UTooltip>

    <template #content>
      <div class="flex w-72 flex-col gap-2 p-3">
        <div class="flex items-center justify-between gap-2">
          <span class="flex items-center gap-1.5 text-xs font-semibold text-highlighted">
            <UIcon
              :name="localOnly ? 'i-lucide-hard-drive' : 'i-lucide-cloud'"
              class="size-3.5"
              :class="live ? 'text-success' : ''"
            />
            {{ localOnly ? t('header.sync.local.title') : t('header.sync.title') }}
          </span>
          <span
            v-if="live"
            class="sync-live-chip shrink-0"
          >
            <span class="sync-live-chip__core">
              <span class="sync-live-chip__dot" aria-hidden="true" />
              <span class="sync-live-chip__label">{{ t('header.sync.chip.live') }}</span>
            </span>
          </span>
          <span
            v-else
            class="text-[11px]"
            :class="localOnly ? 'text-dimmed' : offline ? 'text-warning' : syncing ? 'text-muted' : 'text-dimmed'"
          >{{ statusLabel }}</span>
        </div>

        <p class="text-xs text-dimmed">{{ statusBody }}</p>

        <p v-if="journalUnsafe" class="break-words text-[11px] text-warning" role="alert">
          {{ t('header.sync.journalUnsafe') }}
        </p>

        <p v-if="offline && errorDetail" class="break-words text-[11px] text-warning">
          {{ errorDetail }}
        </p>

        <div v-if="offline" class="flex justify-end pt-1">
          <UButton
            :label="t('header.sync.retry')"
            icon="i-lucide-refresh-cw"
            color="warning"
            variant="soft"
            size="xs"
            :loading="retrying"
            @click="retry"
          />
        </div>
      </div>
    </template>
  </UPopover>
</template>

<style scoped>
.sync-live-chip {
  position: relative;
  display: inline-flex;
  border-radius: 9999px;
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
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--ui-success);
  box-shadow: 0 0 8px color-mix(in oklch, var(--ui-success) 75%, transparent);
  animation: sync-live-dot-breathe 2.2s ease-in-out infinite;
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

@media (prefers-reduced-motion: reduce) {
  .sync-live-chip__dot {
    animation: none !important;
  }
}
</style>
