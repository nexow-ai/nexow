<script setup lang="ts">
// Chrome-less runner for the widget a community post carries — what the mobile
// app opens when a reader taps a widget post. Same sandbox, same bridge and the
// same widget id scheme as the in-app CommunityWidgetPreview, so a reader's
// ctx.state / ctx.store for this post are one thing on both surfaces.
import { parseWidgetDemoData } from '~/widgets/demoData'
import type { PostEmbedPayload } from '~~/server/utils/postEmbed'

definePageMeta({ layout: false })

const route = useRoute()
const postId = computed(() => String(route.params.id ?? ''))
const headers = import.meta.server ? useRequestHeaders(['authorization', 'cookie']) : undefined

const { data: embed, error } = await useAsyncData(
  () => `mobile-post-embed:${postId.value}`,
  () => $fetch<PostEmbedPayload>(`/api/mobile/posts/${encodeURIComponent(postId.value)}/embed`, { headers }),
  { server: true }
)

const demoData = computed(() => parseWidgetDemoData(embed.value?.demo))
const statusCode = computed(() => Number(error.value?.statusCode ?? 500))
const statusMessage = computed(() => error.value?.statusMessage || error.value?.message || 'Unable to load widget')

// The phone's full-screen feed boots the NEXT post's widget ahead of the swipe and
// holds it paused until it lands (WidgetFrame.paused). It calls
// `window.__nexowEmbed.setPaused(bool)`, and leaves `window.__nexowEmbedPaused` for a
// page that hydrates after its call.
declare global {
  interface Window {
    __nexowEmbedPaused?: boolean
    __nexowEmbed?: { setPaused?: (value: boolean) => void }
  }
}
const paused = ref(false)
onMounted(() => {
  paused.value = window.__nexowEmbedPaused === true
  window.__nexowEmbed = {
    ...window.__nexowEmbed,
    setPaused: (value: boolean) => { paused.value = value === true }
  }
})
onBeforeUnmount(() => {
  if (window.__nexowEmbed) delete window.__nexowEmbed.setPaused
})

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
          :widget-id="`community:${embed.id}`"
          :title="embed.title"
          :demo-data="demoData"
          :lineage-id="embed.lineageId"
          :paused="paused"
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
