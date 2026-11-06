<script setup lang="ts">
// The install entry for links from outside the dashboard, such as the mobile app. The server
// has already moved this request to the apps host. Getting the app's worker active first means
// the very first navigation into its scope is already handled by it.
import { widgetAppPath } from '~/widgets/pwa/contract'
import { registerWidgetApp } from '~/widgets/pwa/register'

definePageMeta({ layout: false })
const { t } = useI18n({ useScope: 'global' })
useHead({ title: () => t('widget.install.defaultName'), meta: [{ name: 'robots', content: 'noindex,nofollow' }] })
const route = useRoute()
const failed = ref(false)

async function prepare() {
  failed.value = false
  try {
    const id = typeof route.query.widget === 'string' ? route.query.widget : ''
    const path = widgetAppPath(id)
    await registerWidgetApp(id)
    window.location.replace(`${path}?install=1${window.location.hash}`)
  } catch {
    failed.value = true
    document.getElementById('nexow-widget-splash')?.remove()
  }
}
onMounted(prepare)
</script>

<template>
  <main class="flex min-h-dvh items-center justify-center bg-default p-6 text-default">
    <div class="max-w-sm space-y-4 text-center">
      <template v-if="failed">
        <p>{{ t('widget.install.prepareFailed') }}</p>
        <UButton :label="t('widget.install.state.retry')" @click="prepare" />
      </template>
      <UIcon v-else name="i-lucide-loader-circle" class="size-6 animate-spin" :aria-label="t('common.loading')" />
    </div>
  </main>
</template>
