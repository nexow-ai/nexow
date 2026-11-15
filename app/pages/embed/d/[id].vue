<script setup lang="ts">
import type { MobileDataSession } from '~/widgets/dataCollab/mobile'
definePageMeta({ layout: false })
const route = useRoute()
const id = String(route.params.id ?? '')
const headers = import.meta.server ? useRequestHeaders(['authorization']) : undefined
const token = useState<string | null>('mobile-data-token:' + id, () => null)
if (import.meta.server) token.value = /^Bearer\s+(.+)$/i.exec(headers?.authorization ?? '')?.[1] ?? null
const { data, error } = await useAsyncData('mobile-data-embed:' + id, () => $fetch<{ id: string; title: string; code: string; files?: import('~/widgets/files').WidgetFile[]; dataSession: MobileDataSession }>(`/api/mobile/widget-data/${encodeURIComponent(id)}/embed`, { headers }))
useHead({ title: 'Shared widget · Nexow', meta: [{ name: 'robots', content: 'noindex,nofollow' }, { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' }] })
</script>
<template>
  <main class="h-dvh w-full overflow-hidden bg-default text-default">
    <ClientOnly v-if="data?.code">
      <div class="h-dvh w-full"><WidgetsRuntime :widget-id="data.id" :code="data.code" :files="data.files" :title="data.title" :mobile-auth-token="token" :mobile-data-session="data.dataSession" fill-viewport stats="off" /></div>
      <template #fallback><div class="flex h-dvh items-center justify-center text-sm text-muted">Loading shared widget…</div></template>
    </ClientOnly>
    <section v-else class="flex h-dvh items-center justify-center p-6 text-center"><p role="alert">{{ error?.statusCode === 403 ? 'Access to this shared widget has ended.' : 'This shared widget could not be loaded. Return to Nexow and retry.' }}</p></section>
  </main>
</template>
