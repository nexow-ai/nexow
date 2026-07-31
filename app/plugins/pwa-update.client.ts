// Service-worker update prompt. With pwa.registerType 'prompt' (nuxt.config.ts) an
// updated worker installs and then WAITS — nothing applies it until the page tells it
// to. This plugin is that trigger: when $pwa flags the waiting worker, surface a
// persistent notice with a "Restart now" action that activates it and reloads once,
// at a moment the user chose. Replaces autoUpdate's silent window.location.reload(),
// which made every deploy look like the app booting twice and could kill in-flight
// Copilot runs mid-session.
import { notify } from '~/utils/notify'

export default defineNuxtPlugin(() => {
  const { $pwa } = useNuxtApp()
  if (!$pwa) return // PWA module inactive (dev with devOptions.enabled false)

  watch(
    () => $pwa.needRefresh,
    (needsRefresh) => {
      if (!needsRefresh) return
      notify({
        level: 'info',
        title: 'Update ready',
        description: 'A new version of Nexow has been downloaded.',
        kind: 'system',
        source: 'app',
        record: false,
        duration: 0, // must stay up until acted on — an update should not vanish unread
        actions: [
          {
            label: 'Restart now',
            onClick: () => {
              void $pwa.updateServiceWorker(true)
            }
          }
        ]
      })
    },
    { immediate: true }
  )
})
