<script setup lang="ts">
// "Home screen widget": what this widget will look like on the owner's iPhone
// or Android home screen, at each size, before they go and add it — and how
// to add it, in three steps. The web cannot place a phone widget; it can show
// exactly what one will draw (the glance the widget publishes, or its
// picture until it does).
import type { Glance } from '~/native/glanceContract'
import type { HomeWidgetSize } from '~/native/glancePreview'

const { target, close, loadGlance } = useHomeWidgetPreview()
const { pictureFor } = useWidgetThumbnails()
const colorMode = useColorMode()
const { t } = useI18n()

const size = ref<HomeWidgetSize>('small')
const glance = ref<Glance | null>(null)
const loading = ref(false)

const open = computed({
  get: () => !!target.value,
  set: (v: boolean) => { if (!v) close() }
})
const dark = computed(() => colorMode.value === 'dark')
const picture = computed(() => (target.value ? pictureFor(target.value.widgetId) ?? null : null))

watch(target, async (t) => {
  glance.value = null
  size.value = 'small'
  if (!t) return
  loading.value = true
  glance.value = await loadGlance(t.widgetId)
  loading.value = false
}, { immediate: true })

const sizes = computed(() => [
  { label: t('widget.homeWidget.small'), value: 'small' as const },
  { label: t('widget.homeWidget.medium'), value: 'medium' as const },
  { label: t('widget.homeWidget.large'), value: 'large' as const }
])
</script>

<template>
  <UiModal
    v-model:open="open"
    :title="$t('widget.homeWidget.title')"
    :description="target ? $t('widget.homeWidget.description', { title: target.title }) : ''"
    :ui="{ content: 'sm:max-w-lg' }"
  >
    <template #body>
      <div v-if="target" class="flex flex-col gap-5">
        <div
          class="flex flex-col items-center gap-4 rounded-2xl px-4 py-6"
          :class="dark ? 'bg-gradient-to-br from-teal-950 to-indigo-950' : 'bg-gradient-to-br from-teal-100 to-indigo-100'"
        >
          <p class="text-sm font-semibold text-highlighted">
            {{ glance ? $t('widget.homeWidget.live') : $t('widget.homeWidget.picture') }}
          </p>
          <div class="flex w-full justify-center overflow-hidden">
            <USkeleton v-if="loading" class="size-[158px] rounded-[22px]" />
            <HomeWidgetPreview
              v-else
              :title="target.title"
              :size="size"
              :dark="dark"
              :glance="glance"
              :picture="picture"
              class="max-w-full origin-top"
            />
          </div>
          <UTabs v-model="size" :items="sizes" :content="false" size="xs" class="w-64" />
        </div>

        <ol class="flex flex-col gap-3">
          <li v-for="(step, i) in [$t('widget.homeWidget.step1'), $t('widget.homeWidget.step2'), $t('widget.homeWidget.step3')]" :key="i" class="flex gap-3">
            <span class="flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/15 text-xs font-bold text-primary">{{ i + 1 }}</span>
            <span class="pt-0.5 text-sm text-default">{{ step }}</span>
          </li>
        </ol>
        <p class="text-xs text-dimmed">
          {{ glance ? $t('widget.homeWidget.liveNote') : $t('widget.homeWidget.pictureNote') }}
        </p>
      </div>
    </template>
  </UiModal>
</template>
