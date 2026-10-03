<script setup lang="ts">
// Chrome-less runner for the snapshot a private widget share carries (0156) —
// what the mobile app opens when the share's sender no longer has the original,
// or when its recipient tries it before adding it. The share is readable by its
// two parties only, so the page needs the app's Bearer session; the server
// route checks the caller is one of them.
//
// No ctx.state / ctx.store bootstrap and no connections: this is a preview of
// a snapshot, not a widget in the viewer's account. Adding it (or running the
// sender's own copy) is what gives it those.
import type { WidgetShareEmbedPayload } from '~~/server/utils/widgetShareEmbed'

definePageMeta({ layout: false })

const route = useRoute()
const shareId = computed(() => String(route.params.id ?? ''))
const headers = import.meta.server ? useRequestHeaders(['authorization']) : undefined

const { data: embed, error } = await useAsyncData(
  () => `mobile-share-embed:${shareId.value}`,
  () => $fetch<WidgetShareEmbedPayload>(`/api/mobile/widget-shares/${encodeURIComponent(shareId.value)}/embed`, { headers }),
  { server: true }
)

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
      <!-- The runtime's root is h-full: it needs a parent with a REAL height,
           not a min-height, or the iframe inside falls back to 150px. -->
      <div class="h-dvh w-full">
        <WidgetsRuntime
          :code="embed.code"
          :files="embed.files"
          :widget-id="`share:${embed.id}`"
          :title="embed.title"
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
