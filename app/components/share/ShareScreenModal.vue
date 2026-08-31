<script setup lang="ts">
// Owner-side sharing dialog for one screen (opened from the screen tab's
// right-click menu). Nothing is shared by default — publishing inserts the
// public shared_screens row; from then on the dialog offers the public link,
// "view as visitor" (the actual public page, so the preview IS what visitors
// see), a manual "update shared version" republish, and stop sharing.
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { detectWidgetShareMode } from '~/utils/share/sharedScreens'
import { PROVIDERS } from '~/connections'
import { getWidgetRecord } from '~/widgets/db'
import { activeWidgetVersion } from '~/marketplace/capture'
import { scannableCode } from '~/widgets/files'
import { notify } from '~/utils/notify'

const props = defineProps<{
  open: boolean
  dashboard: Dashboard
}>()

const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const sharing = useSharedScreens()

const row = computed(() => sharing.shareFor(props.dashboard.id))
const shared = computed(() => !!row.value)
const publicUrl = computed(() => (row.value ? sharing.publicUrlFor(row.value) : ''))

onMounted(() => { void sharing.loadOwn() })

// What WILL travel: per-widget live/snapshot classification of the current
// screen (recomputed from the live widget code, so the summary is accurate
// before the owner publishes or republishes).
const modeCounts = ref<{ live: number; snapshot: number; static: number } | null>(null)
watch(
  () => [props.open, props.dashboard.id] as const,
  async ([open]) => {
    if (!open) return
    modeCounts.value = null
    const counts = { live: 0, snapshot: 0, static: 0 }
    for (const w of props.dashboard.widgets) {
      const version = activeWidgetVersion(await getWidgetRecord(w.id))
      if (!version?.code.trim()) continue
      // Across the tree, so this preview agrees with what the published page will decide.
      counts[detectWidgetShareMode(scannableCode(version), (id) => PROVIDERS[id]?.requiresKey).mode]++
    }
    modeCounts.value = counts
  },
  { immediate: true }
)

const publishedDate = computed(() => {
  const iso = row.value?.updated_at
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(locale.value, { day: 'numeric', month: 'short', year: 'numeric' })
})

async function onShare() {
  const { error } = await sharing.share(props.dashboard)
  if (error === 'emptyScreen') {
    notify({ level: 'error', title: t('screens.share.emptyScreen') })
    return
  }
  if (error) {
    notify({ level: 'error', title: t('screens.share.shareFailed'), description: error })
    return
  }
  notify({ level: 'success', title: t('screens.share.shared') })
}

async function onRepublish() {
  const { error } = await sharing.republish(props.dashboard)
  if (error) {
    notify({ level: 'error', title: t('screens.share.updateFailed'), description: error })
    return
  }
  notify({ level: 'success', title: t('screens.share.updated') })
}

const confirmUnshare = ref(false)

async function onUnshare() {
  const { error } = await sharing.unshare(props.dashboard.id)
  confirmUnshare.value = false
  if (error) {
    notify({ level: 'error', title: t('screens.share.unshareFailed'), description: error })
    return
  }
  notify({ level: 'success', title: t('screens.share.unshared') })
}

async function copyLink() {
  if (!publicUrl.value || !navigator?.clipboard) return
  await navigator.clipboard.writeText(publicUrl.value)
  notify({ level: 'success', title: t('screens.share.linkCopied') })
}
</script>

<template>
  <UiModal
    :open="open"
    :title="t('screens.share.title', { name: dashboard.name })"
    :description="shared ? t('screens.share.sharedDescription') : t('screens.share.description')"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-4">
        <!-- What visitors will get: live vs frozen widgets. -->
        <div v-if="modeCounts" class="flex flex-col gap-2 rounded-lg border border-default bg-elevated/40 p-3 text-xs text-muted">
          <span v-if="modeCounts.live || modeCounts.static" class="inline-flex items-center gap-1.5">
            <span class="relative flex size-1.5">
              <span class="relative inline-flex size-1.5 rounded-full bg-success" />
            </span>
            {{ t('screens.share.summaryLive', { count: modeCounts.live + modeCounts.static }) }}
          </span>
          <span v-if="modeCounts.snapshot" class="inline-flex items-center gap-1.5">
            <UIcon name="i-lucide-camera" class="size-3 text-warning" />
            {{ t('screens.share.summarySnapshot', { count: modeCounts.snapshot }) }}
          </span>
          <span v-if="!modeCounts.live && !modeCounts.snapshot && !modeCounts.static">
            {{ t('screens.share.summaryEmpty') }}
          </span>
        </div>

        <template v-if="shared">
          <div class="flex items-center gap-2">
            <UInput
              :model-value="publicUrl"
              readonly
              size="sm"
              class="min-w-0 flex-1"
              :ui="{ base: 'font-mono text-xs' }"
              @focus="($event.target as HTMLInputElement).select()"
            />
            <UButton
              icon="i-lucide-copy"
              color="neutral"
              variant="soft"
              size="sm"
              :aria-label="t('screens.share.copyLink')"
              @click="copyLink"
            />
          </div>

          <p class="text-xs text-muted">
            {{ t('screens.share.lastPublished', { date: publishedDate }) }}
          </p>

          <div class="flex flex-wrap items-center gap-2">
            <UButton
              :to="publicUrl"
              target="_blank"
              external
              icon="i-lucide-eye"
              color="neutral"
              variant="soft"
              size="sm"
            >
              {{ t('screens.share.previewAsVisitor') }}
            </UButton>
            <UButton
              icon="i-lucide-refresh-cw"
              color="primary"
              variant="soft"
              size="sm"
              :loading="sharing.publishing.value"
              @click="onRepublish"
            >
              {{ t('screens.share.updateShared') }}
            </UButton>
            <UButton
              icon="i-lucide-eye-off"
              color="error"
              variant="ghost"
              size="sm"
              class="ml-auto"
              @click="confirmUnshare = true"
            >
              {{ t('screens.share.stopSharing') }}
            </UButton>
          </div>
        </template>

        <template v-else>
          <UButton
            icon="i-lucide-share-2"
            color="primary"
            size="sm"
            class="self-start"
            :loading="sharing.publishing.value"
            @click="onShare"
          >
            {{ t('screens.share.publish') }}
          </UButton>
        </template>
      </div>
    </template>
  </UiModal>

  <UiConfirmModal
    v-model:open="confirmUnshare"
    :title="t('screens.share.unshareConfirmTitle')"
    :description="t('screens.share.unshareConfirmDesc')"
    :confirm-label="t('screens.share.stopSharing')"
    confirm-icon="i-lucide-eye-off"
    @confirm="onUnshare"
  />
</template>
