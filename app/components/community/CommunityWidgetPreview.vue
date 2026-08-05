<script setup lang="ts">
// Live, interactive preview of a shared widget post. Runs the published version
// inside the same sandboxed iframe runtime as the dashboard — code never appears
// in the DOM outside the opaque-origin iframe. Mount is deferred until the post
// scrolls near the viewport so the feed doesn't spin up every widget at once.
import { resolveActiveWidgetCode } from '~/utils/community/widgetArtifact'
import type { WidgetArtifact } from '~/types/profileFeed'

const props = defineProps<{
  postId: string
  artifact: WidgetArtifact
  /** Drop the 200px floor so the host can render a short preview strip. */
  compact?: boolean
}>()

const { t } = useI18n({ useScope: 'global' })

const code = computed(() => resolveActiveWidgetCode(props.artifact))
const widgetId = computed(() => `community:${props.postId}`)

const root = useTemplateRef<HTMLElement>('root')
const mounted = ref(false)
const visible = ref(false)
let observer: IntersectionObserver | null = null

onMounted(() => {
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
    class="relative h-full w-full overflow-hidden bg-default"
    :class="compact ? '' : 'min-h-[200px]'"
    :aria-label="artifact.title"
  >
    <WidgetsRuntime
      v-if="mounted && code"
      :code="code"
      :widget-id="widgetId"
      :paused="!visible"
    />
    <div
      v-else-if="!code"
      class="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-dimmed"
      :class="compact ? '' : 'min-h-[200px]'"
    >
      <UIcon name="i-lucide-triangle-alert" class="size-5" />
      <p class="text-xs">{{ t('community.artifact.previewUnavailable') }}</p>
    </div>
    <div
      v-else
      class="flex h-full items-center justify-center text-dimmed"
      :class="compact ? '' : 'min-h-[200px]'"
    >
      <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
    </div>
  </div>
</template>
