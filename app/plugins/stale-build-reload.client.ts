// A "Page not found" on an outdated tab reloads into the deployed build — once.
//
// See app/utils/staleBuild.ts for why a plain reload is not enough (the service
// worker keeps serving the old shell) and for the rule itself. This plugin only
// wires it: Nuxt's router reports an unknown route through showError → the
// `app:error` hook, both on a client-side navigation and on the first render of
// a shell opened at that path.
import {
  STALE_BUILD_RELOAD_KEY,
  activateNewestServiceWorker,
  fetchLatestBuildId,
  isNotFoundError,
  shouldReloadForStaleBuild,
  staleBuildMarker
} from '~/utils/staleBuild'

function readMarker(): string | null | undefined {
  try {
    return sessionStorage.getItem(STALE_BUILD_RELOAD_KEY)
  } catch {
    return undefined
  }
}

function writeMarker(value: string): boolean {
  try {
    sessionStorage.setItem(STALE_BUILD_RELOAD_KEY, value)
    return sessionStorage.getItem(STALE_BUILD_RELOAD_KEY) === value
  } catch {
    return false
  }
}

export default defineNuxtPlugin((nuxtApp) => {
  const app = useRuntimeConfig().app
  const current = app.buildId
  const assetsDir = `${String(app.baseURL || '/').replace(/\/+$/, '')}/${String(app.buildAssetsDir || '/_nuxt/').replace(/^\/+|\/+$/g, '')}`
  const latestUrl = `${assetsDir}/builds/latest.json`
  let checking = false

  async function recover(): Promise<void> {
    if (checking) return
    checking = true
    try {
      const path = window.location.pathname
      const latest = await fetchLatestBuildId(latestUrl)
      if (!shouldReloadForStaleBuild({ current, latest, path, previous: readMarker() })) return
      if (!writeMarker(staleBuildMarker(path, latest!))) return
      await activateNewestServiceWorker(navigator.serviceWorker)
      window.location.reload()
    } finally {
      checking = false
    }
  }

  nuxtApp.hook('app:error', (error) => {
    if (isNotFoundError(error)) void recover()
  })
})
