// The Elite brand logo (Themes → Logo) as the browser-tab icon: repoint the head's
// icon links while a logo is set, and restore Nexow's when it's cleared or the plan
// lapses (effectivePrefs is already tier-gated).
import { watch } from 'vue'

export default defineNuxtPlugin(() => {
  const { effectivePrefs } = useAppearance()
  if (!effectivePrefs) return

  watch(() => effectivePrefs.value.brandLogo, (logo) => {
    for (const link of document.querySelectorAll<HTMLLinkElement>('link[rel~="icon"]')) {
      link.dataset.nexowHref ??= link.getAttribute('href') ?? ''
      link.dataset.nexowType ??= link.getAttribute('type') ?? ''
      link.href = logo ?? link.dataset.nexowHref
      // Nexow's are typed image/png; a logo may be SVG or JPEG.
      if (logo) link.removeAttribute('type')
      else if (link.dataset.nexowType) link.type = link.dataset.nexowType
    }
  }, { immediate: true })
})
