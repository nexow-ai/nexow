<script setup lang="ts">
import type { WidgetEmbedPayload } from '~~/server/utils/widgetEmbed'
import type { MobileDataSession } from '~/widgets/dataCollab/mobile'
import { mobileTokenOwner } from '~/widgets/dataCollab/mobile'

definePageMeta({ layout: false })

const route = useRoute()
const widgetId = computed(() => String(route.params.id ?? ''))
const headers = import.meta.server ? useRequestHeaders(['authorization']) : undefined
const mobileAccessToken = useState<string | null>(`mobile-widget-embed-token:${widgetId.value}`, () => null)

function bearerToken(value: string | null | undefined): string | null {
  const match = /^Bearer\s+(.+)$/i.exec(value?.trim() ?? '')
  return match?.[1]?.trim() || null
}

if (import.meta.server) {
  mobileAccessToken.value = bearerToken(headers?.authorization)
}

const { data: widget, error } = await useAsyncData(
  () => `mobile-widget-embed:${widgetId.value}`,
  () => $fetch<WidgetEmbedPayload & { dataSession?: MobileDataSession }>(`/api/mobile/widgets/${encodeURIComponent(widgetId.value)}/embed`, { headers, query: route.query.collaboration === '1' ? { collaboration: '1' } : undefined }),
  { server: true }
)

const statusCode = computed(() => Number(error.value?.statusCode ?? 500))
const persistenceSeed = computed(() => {
  const ownerId = mobileTokenOwner(mobileAccessToken.value)
  return ownerId && widget.value?.persistenceLoaded === true ? {
    ownerId, persistenceLoaded: true as const,
    stateRevision: widget.value.stateRevision ?? null,
    storeRevisions: widget.value.storeRevisions ?? {},
    readAt: widget.value.readAt
  } : null
})
const statusMessage = computed(() => error.value?.statusMessage || error.value?.message || 'Unable to load widget')

useHead(() => ({
  title: widget.value?.title ? `${widget.value.title} - Nexow` : 'Widget - Nexow',
  meta: [
    { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
    { name: 'robots', content: 'noindex,nofollow' }
  ]
}))
</script>

<template>
  <main class="h-dvh w-full overflow-hidden bg-default text-default">
    <ClientOnly v-if="widget?.code">
      <!-- The runtime's own root is `h-full`, so its height comes from THIS box.
           Passing `h-dvh` as a class used to land beside that `h-full` on the
           same element, `h-full` won the cascade, the root resolved to auto
           against a min-height parent, and the iframe inside fell back to the
           150px an unsized iframe gets — half a phone of widget, then white. -->
      <div class="h-dvh w-full">
        <WidgetsRuntime
          :code="widget.code"
          :files="widget.files"
          :widget-id="widget.id"
          :title="widget.title"
          :initial-state="widget.state"
          :initial-store-items="widget.storeItems"
          :mobile-persistence-seed="persistenceSeed"
          :mobile-auth-token="mobileAccessToken"
          :mobile-data-session="widget.dataSession"
          :scores-game-key="widget.gameKey ?? null"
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
        <h1 class="text-base font-semibold">This widget cannot run here yet</h1>
        <p class="text-sm text-muted">{{ statusCode }} - {{ statusMessage }}</p>
      </div>
    </section>
  </main>
</template>
