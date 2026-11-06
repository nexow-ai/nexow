// The browser's own install prompt, on the install page.
//
// Chrome holds the event back until the page has a usable manifest and some engagement (a click
// and about 30 seconds of viewing, per web.dev), so there may be nothing to press at first. The
// widget running behind the card makes that wait useful, and browser-menu steps appear after a
// few seconds so nobody is left staring at a button that hasn't lit up.

import { mainAppOrigin } from '~/widgets/pwa/origin'
import { WIDGET_APP_INSTALLED_MESSAGE } from './useWidgetInstall'

interface BeforeInstallPrompt extends Event {
  prompt(): Promise<void>
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>
}

const MENU_HINT_AFTER_MS = 5000

export function useWidgetAppInstallPrompt(widgetId: Ref<string>) {
  const prompt = shallowRef<BeforeInstallPrompt | null>(null)
  const installing = ref(false)
  const installed = ref(false)
  const failed = ref(false)
  const showMenuHint = ref(false)

  /** Tell the sheet that opened this window, which is on the other host. */
  function tellOpener(): void {
    try {
      window.opener?.postMessage({ type: WIDGET_APP_INSTALLED_MESSAGE, widgetId: widgetId.value }, mainAppOrigin(window.location.origin))
    } catch {
      /* the opener is gone, or was never ours */
    }
  }

  async function install(): Promise<void> {
    const event = prompt.value
    if (!event || installing.value) return
    prompt.value = null
    installing.value = true
    failed.value = false
    try {
      await event.prompt()
      if ((await event.userChoice).outcome === 'accepted') {
        installed.value = true
        tellOpener()
      }
    } catch {
      failed.value = true
    } finally {
      installing.value = false
    }
  }

  const onPrompt = (event: Event) => {
    event.preventDefault()
    prompt.value = event as BeforeInstallPrompt
  }
  const onInstalled = () => {
    installed.value = true
    prompt.value = null
    tellOpener()
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  onMounted(() => {
    window.addEventListener('beforeinstallprompt', onPrompt)
    window.addEventListener('appinstalled', onInstalled)
    timer = setTimeout(() => { showMenuHint.value = true }, MENU_HINT_AFTER_MS)
  })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    window.removeEventListener('beforeinstallprompt', onPrompt)
    window.removeEventListener('appinstalled', onInstalled)
  })

  return { prompt, installing, installed, failed, showMenuHint, install }
}
