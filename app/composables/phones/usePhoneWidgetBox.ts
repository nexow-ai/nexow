// A phone widget's box: its own context-menu section, and a close that asks which of
// the box and the phone was meant (the number keeps renting until the phone is deleted).
// The registry is reactive and synchronous — the detector needs the code, which View.vue
// has and the box does not. Moved out of components/dashboard/WidgetBox.vue.

import { computed, ref } from 'vue'
import type { ContextMenuItem } from '@nuxt/ui'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { usePhoneWidgets } from '~/composables/phones/usePhoneWidgets'
import { usePhones } from '~/composables/phones/usePhones'
import { phoneHasNumber } from '~/utils/phones/phoneKind'
import { notify } from '~/utils/notify'

export function usePhoneWidgetBox(widgetId: () => string, locked: () => boolean) {
  const { t } = useI18n({ useScope: 'global' })
  const { dashboardIdOf, reshapeWidgetToPreset, removeWidget: removeWidgetFromStore } = useDashboards()
  const phoneWidgets = usePhoneWidgets()
  const phones = usePhones()
  const phoneId = computed(() => phoneWidgets.phoneIdFor(widgetId()) ?? null)
  const phoneRow = computed(() => (phoneId.value ? phones.get(phoneId.value) : undefined))
  const phoneCloseOpen = ref(false)

  function phoneFailed(fallbackKey: string) {
    return (err: unknown) => {
      const code = (err as { code?: string } | null)?.code
      const known = ['insufficient_credits', 'online_limit', 'no_slots', 'plan_required', 'rent_unpaid', 'not_ready', 'not_found']
      notify({ level: 'error', title: code && known.includes(code) ? t(`phones.actionErrors.${code}`) : t(fallbackKey), force: true })
    }
  }

  function phonePower(on: boolean) {
    if (!phoneId.value) return
    void phones.power(phoneId.value, on).catch(phoneFailed('phones.powerFailed'))
  }

  /** Save and boot again: off, then on (queued until the save lands). */
  function phoneRestart() {
    const id = phoneId.value
    if (!id) return
    void phones.power(id, false).then(() => phones.power(id, true)).catch(phoneFailed('phones.powerFailed'))
  }

  function phoneRetry() {
    if (!phoneId.value) return
    void phones.retry(phoneId.value).catch(phoneFailed('phones.retryFailed'))
  }

  async function copyPhoneNumber() {
    const number = phoneRow.value?.phone_number
    if (!number) return
    try {
      await navigator.clipboard.writeText(number)
      notify({ level: 'info', title: t('phones.editor.copied'), force: true })
    } catch {
      // Clipboard refused — the number is on the box to read.
    }
  }

  function fitPhone() {
    const dashboardId = dashboardIdOf(widgetId())
    if (dashboardId) reshapeWidgetToPreset(dashboardId, widgetId(), 'phone')
  }

  /** The phone was deleted from the close dialog: the box goes without an archive. */
  function onPhoneDeleted() {
    const dashboardId = dashboardIdOf(widgetId())
    if (dashboardId) removeWidgetFromStore(dashboardId, widgetId(), { archive: false })
  }

  const phoneSection = computed<ContextMenuItem | null>(() => {
    if (!phoneId.value) return null
    const row = phoneRow.value
    // Power is an intent: "on" is accepted while setting up or saving too (it boots
    // when the device can), and "off" cancels a pending start as well as a session.
    const canOn = !!row && ['ready', 'provisioning', 'stopping'].includes(row.status) && row.power !== 'on'
    const canOff = !!row && row.power === 'on' && ['ready', 'provisioning', 'starting', 'online', 'stopping'].includes(row.status)
    const running = row?.status === 'online'
    const children: ContextMenuItem[] = [
      canOff
        ? { label: t('phones.menu.powerOff'), icon: 'i-lucide-power-off', onSelect: () => phonePower(false) }
        : { label: t('phones.menu.powerOn'), icon: 'i-lucide-power', disabled: !canOn, onSelect: () => phonePower(true) },
      ...(running ? [{ label: t('phones.menu.restart'), icon: 'i-lucide-refresh-cw', onSelect: phoneRestart }] : []),
      ...(row?.status === 'error' ? [{ label: t('phones.menu.retry'), icon: 'i-lucide-rotate-ccw', onSelect: phoneRetry }] : []),
      // A device-only phone has no number to copy, so the item is not offered at all.
      ...(row && !phoneHasNumber(row)
        ? []
        : [{ label: t('phones.menu.copyNumber'), icon: 'i-lucide-copy', disabled: !row?.phone_number, onSelect: () => { void copyPhoneNumber() } }]),
      { label: t('phones.menu.fit'), icon: 'i-lucide-smartphone', disabled: locked(), onSelect: fitPhone },
      { label: t('phones.menu.delete'), icon: 'i-lucide-trash-2', color: 'error', disabled: locked(), onSelect: () => { phoneCloseOpen.value = true } }
    ]
    return { label: t('phones.editor.title'), icon: 'i-lucide-smartphone', children }
  })

  return { phoneId, phoneCloseOpen, phoneSection, onPhoneDeleted }
}
