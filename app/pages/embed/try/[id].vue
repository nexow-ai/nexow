<script setup lang="ts">
// Chrome-less runner for a store listing — what the phone store's "Try" opens.
//
// Trying is not installing: nothing is copied, counted or put on a screen. The widget
// runs under a THROWAWAY id (`try:<asset>:<session>`), so its ctx.state / ctx.store are
// its own — never the reader's installed copy's, never another try's. The app sends a
// fresh `session` for every try; without one the page mints its own.
import { parseWidgetDemoData } from '~/widgets/demoData'
import type { PostEmbedPayload } from '~~/server/utils/postEmbed'

definePageMeta({ layout: false })

const route = useRoute()
const assetId = computed(() => String(route.params.id ?? ''))
const headers = import.meta.server ? useRequestHeaders(['authorization', 'cookie']) : undefined

const { data: embed, error } = await useAsyncData(
  () => `store-try-embed:${assetId.value}`,
  () => $fetch<PostEmbedPayload>(`/api/mobile/assets/${encodeURIComponent(assetId.value)}/try`, { headers }),
  { server: true }
)

const session = useState(`store-try-session:${assetId.value}`, () => {
  const asked = String(route.query.session ?? '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64)
  return asked || Math.random().toString(36).slice(2, 12)
})
const widgetId = computed(() => `try:${assetId.value}:${session.value}`)

const demoData = computed(() => parseWidgetDemoData(embed.value?.demo))
const statusCode = computed(() => Number(error.value?.statusCode ?? 500))
const statusMessage = computed(() => error.value?.statusMessage || error.value?.message || 'Unable to load widget')

useHead(() => ({
  title: embed.value?.title ? `${embed.value.title} - Nexow` : 'Widget - Nexow',
  meta: [
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
    { name: 'robots', content: 'noindex,nofollow' }
  ]
}))
</script>

<template>
  <main class="h-dvh w-full overflow-hidden bg-default text-default">
    <ClientOnly v-if="embed?.code">
      <div class="h-dvh w-full">
        <WidgetsRuntime
          :code="embed.code"
          :files="embed.files"
          :widget-id="widgetId"
          :title="embed.title"
          :demo-data="demoData"
          :lineage-id="embed.lineageId"
          fill-viewport
          stats="off"
        />
      </div>
      <template #fallback>
        <div class="flex h-dvh items-center justify-center text-sm text-muted">
          Loading widget...
        </div>
      </template>
    </ClientOnly>

    <section v-else class="flex h-dvh items-center justify-center px-6 text-center">
      <div class="max-w-sm space-y-3">
        <div class="mx-auto flex size-10 items-center justify-center rounded-full bg-muted">
          <UIcon name="i-lucide-cloud-off" class="size-5 text-muted" />
        </div>
        <h1 class="text-base font-semibold">This widget cannot run here</h1>
        <p class="text-sm text-muted">{{ statusCode }} - {{ statusMessage }}</p>
      </div>
    </section>
  </main>
</template>
