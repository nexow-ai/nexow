<script setup lang="ts">
definePageMeta({ layout: false })

const route = useRoute()
const widgetId = computed(() => String(route.params.id ?? ''))
const headers = import.meta.server ? useRequestHeaders(['authorization']) : undefined

const { data: widget, error } = await useAsyncData(
  () => `mobile-widget-embed:${widgetId.value}`,
  () => $fetch(`/api/mobile/widgets/${encodeURIComponent(widgetId.value)}/embed`, { headers }),
  { server: true }
)

const statusCode = computed(() => Number(error.value?.statusCode ?? 500))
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
  <main class="min-h-dvh bg-default text-default">
    <ClientOnly v-if="widget?.code">
      <WidgetsRuntime
        class="h-dvh w-full"
        :code="widget.code"
        :files="widget.files"
        :widget-id="widget.id"
        :title="widget.title"
        stats="off"
      />
      <template #fallback>
        <div class="flex min-h-dvh items-center justify-center text-sm text-muted">
          Loading widget...
        </div>
      </template>
    </ClientOnly>

    <section v-else class="flex min-h-dvh items-center justify-center px-6 text-center">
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
