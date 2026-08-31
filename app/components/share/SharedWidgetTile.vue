<script setup lang="ts">
// One widget of a shared (read-only) dashboard, as a visitor sees it.
//
// Live/static widgets run the published code in the same sandboxed iframe
// runtime as the dashboard (the CommunityWidgetPreview pattern: mount deferred
// until near the viewport, data paused while off-screen). Widgets that need the
// owner's keys render the frozen thumbnail captured at publish time instead —
// and every data-bearing tile carries a badge saying which one it is:
// "Live" (refreshing) or "Snapshot · <date>" (fixed).
import type { AssetWidget } from '~/marketplace/assetTypes'
import type { SharedWidgetMeta } from '~/types/sharedScreens'
import { detectWidgetShareMode } from '~/utils/share/sharedScreens'
import { scannableCode } from '~/widgets/files'
import { PROVIDERS } from '~/connections'

const props = defineProps<{
  widget: AssetWidget
  meta?: SharedWidgetMeta
  /** The shared_screens row id — namespaces the sandbox widget ids. */
  shareId: string
  /** Publication time — the snapshot date when the capture has none. */
  updatedAt: string
}>()

const { t, locale } = useI18n({ useScope: 'global' })

// The stored meta wins; a missing entry (older row) falls back to the same
// static scan the owner ran at publish time.
const mode = computed(() => {
  if (props.meta) return props.meta.mode
  // The whole tree: a keyed venue named only in lib/data.js would otherwise read as
  // 'live' and hand the visitor a widget that can only ask them to connect it.
  return detectWidgetShareMode(scannableCode(props.widget), (id) => PROVIDERS[id]?.requiresKey).mode
})

const widgetId = computed(() => `shared:${props.shareId}:${props.widget.ref}`)

const snapshotDate = computed(() => {
  const iso = props.meta?.capturedAt || props.updatedAt
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleDateString(locale.value, { day: 'numeric', month: 'short', year: 'numeric' })
})

const venuesLabel = computed(() => (props.meta?.venues ?? []).join(', '))

// Deferred mount + off-screen pause (the CommunityWidgetPreview pattern) so a
// dense shared dashboard doesn't spin up every iframe at once.
const root = useTemplateRef<HTMLElement>('root')
const mounted = ref(false)
const visible = ref(false)
let observer: IntersectionObserver | null = null

onMounted(() => {
  if (mode.value === 'snapshot') return
  if (!root.value || typeof IntersectionObserver === 'undefined') {
    mounted.value = true
    visible.value = true
    return
  }
  observer = new IntersectionObserver(
    (entries) => {
      const onScreen = entries.some((e) => e.isIntersecting)
      if (onScreen) mounted.value = true
      visible.value = onScreen
    },
    { rootMargin: '160px' }
  )
  observer.observe(root.value)
})

onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div
    ref="root"
    class="flex h-full w-full flex-col overflow-hidden rounded-lg border border-default bg-default"
  >
    <div
      v-if="!widget.headerHidden"
      class="flex h-7 shrink-0 items-center gap-2 border-b border-default bg-elevated/40 px-2"
    >
      <span class="min-w-0 truncate text-xs font-medium text-default">{{ widget.title }}</span>
      <span class="ml-auto shrink-0">
        <ShareDataBadge :mode="mode" :snapshot-date="snapshotDate" :venues="venuesLabel" />
      </span>
    </div>

    <div class="relative min-h-0 flex-1">
      <!-- Keyed widget: the frozen thumbnail captured owner-side. -->
      <template v-if="mode === 'snapshot'">
        <img
          v-if="meta?.thumb"
          :src="meta.thumb"
          :alt="widget.title"
          class="h-full w-full object-cover object-top"
        >
        <div
          v-else
          class="flex h-full flex-col items-center justify-center gap-1.5 px-3 text-center text-dimmed"
        >
          <UIcon name="i-lucide-lock" class="size-4" />
          <p class="text-[11px] leading-snug">{{ t('screens.share.viewer.noSnapshot') }}</p>
        </div>
      </template>

      <!-- Keyless / static widget: runs live in the visitor's sandbox. -->
      <WidgetsRuntime
        v-else-if="mounted && widget.code"
        :code="widget.code"
        :files="widget.files"
        :widget-id="widgetId"
        :zoom="widget.contentZoom"
        :paused="!visible"
        stats="off"
      />
      <div v-else class="flex h-full items-center justify-center">
        <ThemesActiveLoader :size="22" :label="t('screens.share.viewer.loadingWidget')" />
      </div>

      <!-- Headerless tiles still say whether their data is fixed or refreshing. -->
      <span
        v-if="widget.headerHidden"
        class="absolute right-1.5 top-1.5 z-10"
      >
        <ShareDataBadge :mode="mode" :snapshot-date="snapshotDate" :venues="venuesLabel" overlay />
      </span>
    </div>
  </div>
</template>
