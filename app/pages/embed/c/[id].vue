<script setup lang="ts">
// Chrome-less runner for the widget a comment answered with (0174) — what the
// mobile app opens when a reader runs it. Same sandbox and bridge as /embed/p;
// the widget id is `community:comment:<id>`, as the thread's CommunityCommentWidget
// scopes it, so a reader's ctx.state is one thing on both surfaces.
import { parseWidgetDemoData } from '~/widgets/demoData'
import type { PostEmbedPayload } from '~~/server/utils/postEmbed'

definePageMeta({ layout: false })

const route = useRoute()
const commentId = computed(() => String(route.params.id ?? ''))
const headers = import.meta.server ? useRequestHeaders(['authorization', 'cookie']) : undefined

const { data: embed, error } = await useAsyncData(
  () => `mobile-comment-embed:${commentId.value}`,
  () => $fetch<PostEmbedPayload>(`/api/mobile/comments/${encodeURIComponent(commentId.value)}/embed`, { headers }),
  { server: true }
)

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
      <!-- The runtime's root is h-full: it needs a parent with a REAL height,
           not a min-height, or the iframe inside falls back to 150px. -->
      <div class="h-dvh w-full">
        <WidgetsRuntime
          :code="embed.code"
          :files="embed.files"
          :widget-id="`community:comment:${embed.id}`"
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
