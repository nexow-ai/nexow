// Periodic product tips as toasts. Starts once the workspace is ready (and tips
// are enabled), fires tip n after n more minutes (1, then +2, then +3, …).
// Skips when the tab is hidden or while the onboarding robot is running
// (see canShowTip), and avoids repeating the last tip.
// Titles/descriptions come from the `tips` i18n namespace.
// Tips with a demo (~/tips/demos) also offer Try: the robot walks the user
// through it on the real chrome (TipsDemo.vue).
import { h } from 'vue'
import type { Composer } from 'vue-i18n'
import TipToastBody from '~/components/tips/TipToastBody.vue'
import {
  TIP_CATALOG,
  TIP_TOAST_DURATION_MS,
  canShowTip,
  tipIntervalMs
} from '~/tips/catalog'
import { tipDemoId } from '~/tips/demos'
import { bootState } from '~/composables/account/useAppBoot'
import { useOnboarding } from '~/composables/account/useOnboarding'
import { useTipDemo } from '~/composables/ui-chrome/useTipDemo'
import { useTips } from '~/composables/ui-chrome/useTips'

export default defineNuxtPlugin((nuxtApp) => {
  const toast = useToast()
  const { t } = nuxtApp.$i18n as Composer
  const { tipsEnabled, requestDeactivate } = useTips()
  // The onboarding robot owns the screen while it's running (see showTip).
  const { active: onboardingActive } = useOnboarding()
  const demo = useTipDemo()
  // Tips render a custom toast body, so they never pass through notify()'s sink —
  // they have to record themselves or the history would be missing a whole category
  // of what the platform said.
  const history = useNoticeHistory()

  let lastTipId: string | null = null
  let lastToastId: string | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  /** 1-based ordinal of the next tip to arm (delay = n minutes). */
  let nextTipNumber = 1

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
    // The rules (including "never talk over the onboarding robot") live in
    // canShowTip so they're unit-testable without driving this timer loop.
    // A blocked tip is still re-armed below, so it's deferred, not dropped.
    const gate = {
      tipsEnabled: tipsEnabled.value,
      bootReady: bootState() === 'ready',
      visible: typeof document === 'undefined' || document.visibilityState === 'visible',
      onboardingActive: onboardingActive.value,
      demoActive: demo.active.value
    }
    if (!canShowTip(gate)) return

    const tip = pickTip()
    if (!tip) return
    lastTipId = tip.id

    const toastId = `tip-${tip.id}-${Date.now()}`
    // ONE tip on screen at a time. The 10s auto-dismiss is paused by the toaster
    // whenever the stack is hovered (and timers throttle in background tabs), so
    // an unattended session used to accumulate a whole column of tips — each new
    // tip now replaces whatever tip is still showing. remove() on an id that
    // already dismissed itself is a no-op.
    if (lastToastId) toast.remove(lastToastId)
    lastToastId = toastId

    history.record({
      level: 'info',
      kind: 'tip',
      source: 'tips',
      title: t(`tips.items.${tip.id}.title`),
      description: t(`tips.items.${tip.id}.description`),
      meta: { tip: tip.id, category: tip.category }
    })

    toast.add({
      id: toastId,
      // Custom body replaces icon + title + description: bigger TIP chip in the
      // leading position (with category tooltip), tip icon before the title.
      title: h(TipToastBody, {
        badge: t('tips.badge'),
        category: t(`tips.categories.${tip.category}`),
        icon: tip.icon,
        title: t(`tips.items.${tip.id}.title`),
        description: t(`tips.items.${tip.id}.description`)
      }),
      color: 'neutral',
      orientation: 'vertical',
      actions: [
        ...(tipDemoId(tip.id)
          ? [{
              label: t('tips.try'),
              icon: 'i-lucide-play',
              color: 'primary' as const,
              variant: 'solid' as const,
              onClick: () => {
                toast.remove(toastId)
                demo.start(tip.id)
              }
            }]
          : []),
        {
          label: t('tips.understood'),
          icon: 'i-lucide-check',
          color: 'primary' as const,
          variant: 'soft' as const,
          onClick: () => toast.remove(toastId)
        },
        {
          label: t('tips.deactivate.action'),
          icon: 'i-lucide-bell-off',
          color: 'neutral' as const,
          variant: 'ghost' as const,
          onClick: () => {
            toast.remove(toastId)
            requestDeactivate()
          }
        }
      ],
      duration: TIP_TOAST_DURATION_MS
    })
  }

  function schedule(delayMs: number) {
    if (timer != null) return
    timer = setTimeout(() => {
      timer = null
      showTip()
      // Always arm the next tip, even if this one was skipped (hidden tab).
      if (tipsEnabled.value && bootState() === 'ready') {
        nextTipNumber += 1
        schedule(tipIntervalMs(nextTipNumber))
      }
    }, delayMs)
  }

  function start() {
    if (!tipsEnabled.value) return
    nextTipNumber = 1
    schedule(tipIntervalMs(nextTipNumber))
  }

  function stop() {
    if (timer == null) return
    clearTimeout(timer)
    timer = null
  }

  // Wait until the workspace is ready so tips never fire on the auth wall /
  // splash. Re-check on boot + tips-enabled transitions.
  watch(
    [() => bootState(), tipsEnabled],
    ([state, enabled]) => {
      stop()
      if (state === 'ready' && enabled) start()
    },
    { immediate: true }
  )

  if (import.meta.hot) {
    import.meta.hot.dispose(() => stop())
  }
})
