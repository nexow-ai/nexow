// The phone tool's deps (part of useCopilotAppDeps).

import { phoneControlFor } from '~/composables/phones/phoneControlRegistry'
import { phoneView } from '~/utils/phones/phoneView'
import { ANDROID_WIDGET_TITLE, phoneWidgetTitle } from '~/utils/dashboard/phoneWidget'
import type { PhoneDeps } from '~/copilot/copilotPhone'
import { LOOK_MAX_EDGE } from './helpers'
import type { AppDepsContext } from './context'

/** The phone tool's hands: the store for rows and power, the registry for the live player. */
export function phoneDeps(x: AppDepsContext): PhoneDeps {
  const { nuxtApp, dashboards, c } = x
  const titleOf = (id: string): string => {
    const widgetId = phoneControlFor(id)?.widgetId
    const widget = widgetId ? dashboards.activeDashboard.value?.widgets.find((w) => w.id === widgetId) : undefined
    const row = c().phones.get(id)
    return widget?.title || row?.label || row?.phone_number || ANDROID_WIDGET_TITLE
  }
  const fail = (err: unknown): never => {
    throw new Error(err instanceof Error ? err.message : String(err))
  }
  return {
    list: async () => {
      const phones = c().phones
      if (!phones.loaded.value) await phones.load()
      return phones.list.value
        .filter((row) => row.status !== 'deleting')
        .map((row) => ({
          id: row.id,
          title: titleOf(row.id),
          state: phoneView(row, { loading: false }).kind,
          number: row.phone_number,
          onScreen: !!phoneControlFor(row.id)
        }))
    },
    handle: (id) => phoneControlFor(id),
    capture: async (id) => {
      const video = phoneControlFor(id)?.video()
      if (!video?.videoWidth || typeof document === 'undefined') return null
      const scale = Math.min(1, LOOK_MAX_EDGE / Math.max(video.videoWidth, video.videoHeight))
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(video.videoWidth * scale))
      canvas.height = Math.max(1, Math.round(video.videoHeight * scale))
      const ctx = canvas.getContext('2d')
      if (!ctx) return null
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      const url = canvas.toDataURL('image/jpeg', 0.75)
      return {
        image: { mediaType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) },
        width: canvas.width,
        height: canvas.height,
        videoWidth: video.videoWidth,
        videoHeight: video.videoHeight
      }
    },
    power: async (id, on) => {
      await c().phones.power(id, on).catch(fail)
    },
    create: async ({ withNumber, country, title }) => {
      const phones = c().phones
      const quote = await phones.countries().catch(fail)
      // The user's yes on the confirm (which names the cost) accepts the current terms.
      const row = await phones.create(withNumber && country
        ? { withNumber: true, countryCode: country, termsVersion: quote.termsVersion }
        : { withNumber: false, termsVersion: quote.termsVersion }).catch(fail)
      let region = country ?? ''
      try {
        if (country) region = new Intl.DisplayNames([nuxtApp.$i18n?.locale?.value ?? 'en'], { type: 'region' }).of(country) ?? country
      } catch { /* keep the code */ }
      const name = title || (withNumber && region ? phoneWidgetTitle(region) : ANDROID_WIDGET_TITLE)
      const widgetId = await dashboards.addPhoneWidget({ phoneId: row.id, title: name, prompt: withNumber && region ? `Phone: ${region}` : ANDROID_WIDGET_TITLE })
      if (!widgetId) {
        // Nothing would show it: release it rather than leave it renting unseen.
        await phones.remove(row.id).catch(() => {})
        throw new Error('The current screen is locked or missing, so the phone could not be placed. Nothing was created.')
      }
      dashboards.reshapeWidgetToPreset(undefined, widgetId, 'phone')
      await phones.power(row.id, true).catch(fail)
      return { phoneId: row.id, widgetId, title: name }
    },
    quote: async (country) => {
      const q = await c().phones.countries()
      const offer = country ? q.countries.find((x) => x.cc === country && x.available) : undefined
      return { minute: q.minuteCredits ?? null, monthly: offer?.monthlyCredits ?? null }
    },
    allowed: () => c().phoneAccess.tierAllows.value
  }
}
