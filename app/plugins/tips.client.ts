// Periodic product tips as toasts. Starts once the workspace is ready, fires
// every 5 minutes, skips when the tab is hidden, and avoids repeating the
// last tip. Titles/descriptions come from the `tips` i18n namespace.
import { h } from 'vue'
import type { Composer } from 'vue-i18n'
import UBadge from '@nuxt/ui/components/Badge.vue'
import { TIP_CATALOG, TIP_INTERVAL_MS, TIP_TOAST_DURATION_MS } from '~/tips/catalog'
import { bootState } from '~/composables/account/useAppBoot'

export default defineNuxtPlugin((nuxtApp) => {
  const toast = useToast()
  const { t } = nuxtApp.$i18n as Composer

  let lastTipId: string | null = null
  let timer: ReturnType<typeof setInterval> | null = null

  function pickTip() {
    if (TIP_CATALOG.length === 0) return null
    if (TIP_CATALOG.length === 1) return TIP_CATALOG[0]!
    let tip = TIP_CATALOG[Math.floor(Math.random() * TIP_CATALOG.length)]!
    // Avoid showing the same tip twice in a row.
    let guard = 0
    while (tip.id === lastTipId && guard++ < 8) {
      tip = TIP_CATALOG[Math.floor(Math.random() * TIP_CATALOG.length)]!
    }
    return tip
  }

  function showTip() {
    if (bootState() !== 'ready') return
    if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return

    const tip = pickTip()
    if (!tip) return
    lastTipId = tip.id

    toast.add({
      title: h('div', { class: 'flex items-center justify-between gap-2' }, [
        h('span', { class: 'min-w-0' }, t(`tips.items.${tip.id}.title`)),
        h(UBadge, {
          label: t('tips.badge'),
          color: 'primary',
          variant: 'soft',
          size: 'xs',
          class: 'shrink-0 uppercase tracking-wider'
        })
      ]),
      description: t(`tips.items.${tip.id}.description`),
      icon: tip.icon,
      color: 'neutral',
      duration: TIP_TOAST_DURATION_MS
    })
  }

  function start() {
    if (timer != null) return
    timer = setInterval(showTip, TIP_INTERVAL_MS)
  }

  function stop() {
    if (timer == null) return
    clearInterval(timer)
    timer = null
  }

  // Wait until the workspace is ready so tips never fire on the auth wall /
  // splash. Re-check on boot transitions (sign-out → wall stops the timer).
  watch(
    () => bootState(),
    (state) => {
      if (state === 'ready') start()
      else stop()
    },
    { immediate: true }
  )

  if (import.meta.hot) {
    import.meta.hot.dispose(() => stop())
  }
})
