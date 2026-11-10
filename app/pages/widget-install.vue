<script setup lang="ts">
// The install entry for links from outside the dashboard, such as the mobile app
// (`/widget-install#widget=<id>`, see widgetInstallId). It runs twice:
//   - On the main host, it hands a session this browser already has there over to the apps
//     host with a one-time link (see installEntry.ts), then leaves for it.
//   - On the apps host, getting the app's worker active first means the very first navigation
//     into its scope is already handled by it.
import { widgetAppPath, widgetInstallId } from '~/widgets/pwa/contract'
import { widgetInstallHandoff } from '~/widgets/pwa/installEntry'
import { registerWidgetApp } from '~/widgets/pwa/register'
import { deviceKey } from '~/devices/deviceIdentity'
import { hasCookieConsent } from '~/utils/cookieConsent'

definePageMeta({ layout: false })
const { t } = useI18n({ useScope: 'global' })
useHead({ title: () => t('widget.install.defaultName'), meta: [{ name: 'robots', content: 'noindex,nofollow' }] })
const route = useRoute()
const client = useSupabaseClient()
const failed = ref(false)

async function prepare() {
  failed.value = false
  try {
    const id = widgetInstallId(route.hash, route.query.widget)
    const next = await widgetInstallHandoff(id, {
      origin: window.location.origin,
      hash: window.location.hash,
      signedIn: async () => !!(await client.auth.getSession()).data.session,
      mintTicket: async (widgetId) => (await $fetch<{ ticket: string }>('/api/widget-app/tickets', {
        method: 'POST',
        body: { widgetId, kind: 'same-device' }
      })).ticket,
      consent: hasCookieConsent(),
      device: deviceKey
    })
    if (next) {
      window.location.replace(next)
      return
    }
    const path = widgetAppPath(id)
    // A worker that can't register (some in-app and third-party browsers) must not block the
    // install page: iOS Home Screen apps don't need it, and the app page registers it again.
    await registerWidgetApp(id).catch(() => undefined)
    // The rest of the fragment (a sign-in link, the cookie answer) is for the app page. The id
    // already is the path there.
    const rest = new URLSearchParams(window.location.hash.replace(/^#/, ''))
    rest.delete('widget')
    const hash = rest.toString()
    window.location.replace(`${path}?install=1${hash ? `#${hash}` : ''}`)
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
