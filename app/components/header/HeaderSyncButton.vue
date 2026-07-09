<script setup lang="ts">
// Header cloud-sync button: a git-like Save affordance. One icon reflects the state
// (saved / unsaved / updates-available / diverged / syncing / error); clicking opens a
// popover that lists what changed locally and offers the one action that fits —
// Save to cloud, Pull updates, or Review changes. Only rendered when signed in.
import { notify } from '~/utils/notify'
import type { SyncDomain } from '~/sync/domains'

const { t } = useI18n()
const sync = useSync()

const open = ref(false)
// Refresh the local change list + cloud-ahead flag when the popover opens, so the list
// is current without polling the network every tick.
watch(open, (v) => { if (v) void sync.refreshStatus() })

const state = computed(() => sync.syncState.value)

// Per-state trigger appearance. The dot mirrors HeaderPanels' active indicator.
const view = computed(() => {
  switch (state.value) {
    case 'unsaved':
      return { icon: 'i-lucide-cloud-upload', iconClass: 'text-primary', dot: 'bg-primary', tip: t('header.sync.tip.unsaved', { n: sync.changeCount.value }) }
    case 'updates':
      return { icon: 'i-lucide-cloud-download', iconClass: 'text-info', dot: 'bg-info', tip: t('header.sync.tip.updates') }
    case 'diverged':
      return { icon: 'i-lucide-cloud-alert', iconClass: 'text-warning', dot: 'bg-warning', tip: t('header.sync.tip.diverged') }
    case 'error':
      return { icon: 'i-lucide-cloud-alert', iconClass: 'text-error', dot: '', tip: t('header.sync.tip.error') }
    case 'syncing':
      return { icon: 'i-lucide-cloud', iconClass: 'text-muted', dot: '', tip: t('header.sync.tip.syncing') }
    default: // clean
      return { icon: 'i-lucide-cloud-check', iconClass: 'text-dimmed', dot: '', tip: t('header.sync.tip.clean') }
  }
})

const syncing = computed(() => sync.status.value === 'syncing')
const changed = computed(() => sync.changes.value.filter((c) => c.changed))

const DOMAIN_ICON: Record<SyncDomain, string> = {
  widgets: 'i-lucide-box',
  layout: 'i-lucide-layout-dashboard',
  settings: 'i-lucide-settings-2',
  connections: 'i-lucide-plug'
}

function domainSummary(d: { domain: SyncDomain; added: number; removed: number; modified: number }): string {
  // Widgets / connections carry item counts; layout / settings are a single blob.
  if (d.domain === 'widgets' || d.domain === 'connections') {
    const parts: string[] = []
    if (d.added) parts.push(t('header.sync.count.added', { n: d.added }))
    if (d.modified) parts.push(t('header.sync.count.modified', { n: d.modified }))
    if (d.removed) parts.push(t('header.sync.count.removed', { n: d.removed }))
    if (parts.length) return parts.join(' · ')
  }
  return t('header.sync.count.updated')
}

const lastSavedLabel = computed(() => {
  if (!sync.lastSyncedAt.value) return t('header.sync.never')
  return t('header.sync.savedAt', { time: relTime(sync.lastSyncedAt.value) })
})

// Lightweight relative time ("2m ago") to avoid a date lib in the header.
function relTime(ts: number): string {
  const s = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (s < 60) return t('header.sync.rel.now')
  const m = Math.round(s / 60)
  if (m < 60) return t('header.sync.rel.min', { n: m })
  const h = Math.round(m / 60)
  if (h < 24) return t('header.sync.rel.hour', { n: h })
  return t('header.sync.rel.day', { n: Math.round(h / 24) })
}

async function save() {
  await sync.pushNow()
  open.value = false
  if (sync.status.value === 'error' || sync.merge.value) return // diverged → merge sheet took over
  notify({ level: 'success', title: t('header.sync.toast.savedTitle'), description: t('header.sync.toast.savedBody') })
}

async function pull() {
  open.value = false
  await sync.pullNow() // reloads on a clean fast-forward; opens the merge if diverged
}

async function review() {
  open.value = false
  await sync.reviewChanges() // fetches the real cloud meta + clears any snooze, then opens the merge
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
          :class="[open ? 'bg-elevated' : '', syncing ? '' : view.iconClass]"
        />
        <span
          v-if="view.dot && !syncing"
          class="pointer-events-none absolute right-1 top-1 size-1.5 rounded-full"
          :class="view.dot"
        />
      </div>
    </UTooltip>

    <template #content>
      <div class="flex w-72 flex-col gap-2 p-3">
        <!-- Header -->
        <div class="flex items-center justify-between gap-2">
          <span class="flex items-center gap-1.5 text-xs font-semibold text-highlighted">
            <UIcon name="i-lucide-cloud" class="size-3.5" />
            {{ t('header.sync.title') }}
          </span>
          <span class="text-[11px] text-dimmed">{{ lastSavedLabel }}</span>
        </div>

        <!-- Clean: nothing to do -->
        <div v-if="state === 'clean'" class="flex items-center gap-1.5 py-1 text-xs text-dimmed">
          <UIcon name="i-lucide-check" class="size-3.5 text-success" />
          {{ t('header.sync.allSaved') }}
        </div>

        <!-- Cloud moved ahead, nothing local -->
        <div v-else-if="state === 'updates'" class="flex items-start gap-1.5 py-1 text-xs text-muted">
          <UIcon name="i-lucide-cloud-download" class="mt-0.5 size-3.5 shrink-0 text-info" />
          {{ t('header.sync.updatesBody') }}
        </div>

        <!-- Local change list (unsaved / diverged) -->
        <template v-else>
          <p v-if="state === 'diverged'" class="text-[11px] text-warning">{{ t('header.sync.divergedBody') }}</p>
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

        <!-- Primary action -->
        <div v-if="state !== 'clean'" class="flex justify-end pt-1">
          <UButton
            v-if="state === 'unsaved'"
            :label="t('header.sync.save')"
            icon="i-lucide-cloud-upload"
            color="primary"
            size="xs"
            :loading="syncing"
            @click="save"
          />
          <UButton
            v-else-if="state === 'updates'"
            :label="t('header.sync.pull')"
            icon="i-lucide-cloud-download"
            color="info"
            size="xs"
            :loading="syncing"
            @click="pull"
          />
          <UButton
            v-else-if="state === 'diverged'"
            :label="t('header.sync.review')"
            icon="i-lucide-git-merge"
            color="warning"
            size="xs"
            :loading="syncing"
            @click="review"
          />
        </div>
      </div>
    </template>
  </UPopover>
</template>
