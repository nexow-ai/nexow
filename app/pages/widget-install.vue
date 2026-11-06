<script setup lang="ts">
import { widgetAppPath, widgetInstallId } from '~/widgets/pwa/contract'
import { registerWidgetApp } from '~/widgets/pwa/register'

definePageMeta({ layout: false })
useHead({ title: 'Install widget · Nexow', meta: [{ name: 'robots', content: 'noindex,nofollow' }] })
const route = useRoute()
const failed = ref(false)
async function prepare() {
  failed.value = false
  try {
    const id = widgetInstallId(route.hash, route.query.widget)
    const path = widgetAppPath(id)
    // A worker that cannot register (some in-app/third-party browsers) must not block
    // the install page: Home Screen apps on iOS don't need it, and the app page retries.
    await registerWidgetApp(id).catch(() => {})
    // This single-segment, query-less entry (the id rides in the #fragment) escapes
    // even an older dashboard SW's fallback.
    // Its nested worker is active before the first navigation into the app scope.
    window.location.replace(`${path}?install=1`)
  } catch { failed.value = true }
}
onMounted(prepare)
</script>

<template>
  <main class="flex min-h-dvh items-center justify-center bg-default p-6 text-default">
    <div class="max-w-sm space-y-4 text-center">
      <h1 class="text-xl font-semibold">Nexow</h1>
      <p>{{ failed ? 'Unable to prepare this widget. Check the link and your connection.' : 'Preparing your widget…' }}</p>
      <UButton v-if="failed" @click="prepare">Retry</UButton>
      <UIcon v-else name="i-lucide-loader-circle" class="size-6 animate-spin" />
    </div>
  </main>
</template>
