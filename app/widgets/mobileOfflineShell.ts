import { requestNativePersistence } from './mobilePersistence/native'
import { importsOf } from './moduleGraph'
import type { DataSessionInfo } from './dataCollab/contracts'
import type { WidgetEmbedPayload } from '~~/server/utils/widgetEmbed'
import { APP_LOCALES, BUNDLED_LOCALE } from '../../i18n/locale-manifest'
import { remoteLocaleUrls } from '#build/remote-locales.mjs'

declare const __I18N_SERVER_ROUTE__: string
declare const __I18N_LOCALE_HASHES__: Record<string, string>
const localeCodes = new Set<string>(APP_LOCALES.map(locale => locale.code))
const publicLocalePath = (url: URL) => !url.search && !url.hash && (
  /^\/_i18n\/[a-f0-9]{8}\/(en|es|pt|fr|de|zh|ja)\/messages\.json$/.test(url.pathname)
  || /^\/i18n\/(es|pt|fr|de|zh|ja)\.[a-f0-9]{10}\.json$/.test(url.pathname)
)
interface LocaleAssets { prefix: string; hashes: Record<string, string>; remote: Record<string, string> }
export function nativeWidgetLocaleResources(locales: readonly string[], assets: LocaleAssets = {
  prefix: typeof __I18N_SERVER_ROUTE__ === 'string' ? __I18N_SERVER_ROUTE__ : '',
  hashes: typeof __I18N_LOCALE_HASHES__ === 'object' ? __I18N_LOCALE_HASHES__ : {},
  remote: remoteLocaleUrls
}): string[] {
  if (assets.prefix !== '/_i18n') throw new Error('Offline language metadata is unavailable.')
  const resources: string[] = []
  for (const locale of new Set([...locales, BUNDLED_LOCALE])) {
    if (!localeCodes.has(locale) || !/^[a-f0-9]{8}$/.test(assets.hashes[locale] ?? '')) throw new Error('Offline language metadata is unavailable.')
    resources.push(`${assets.prefix}/${assets.hashes[locale]}/${locale}/messages.json`)
    const remote = assets.remote[locale]
    if (locale !== BUNDLED_LOCALE && !remote) throw new Error('Offline language metadata is unavailable.')
    if (remote) {
      if (locale === BUNDLED_LOCALE || !new RegExp(`^/i18n/${locale}\\.[a-f0-9]{10}\\.json$`).test(remote)) throw new Error('Offline language metadata is unavailable.')
      resources.push(remote)
    }
  }
  return resources
}

export interface NativeWidgetProof { ownerId: string; widgetId: string; token: string | null; allowed: boolean; onlineAuth: boolean }
export type NativeWidgetPayload = Partial<WidgetEmbedPayload> & Pick<WidgetEmbedPayload, 'id' | 'title' | 'code'> & { readAt?: string; dataSession?: { id: string; viewerId: string }; sharedSnapshot?: DataSessionInfo }
export interface NativeWidgetLaunch { proof: NativeWidgetProof; payload: NativeWidgetPayload; offline: boolean }
type Request = <T>(method: string, params?: Record<string, unknown>) => Promise<T>
export { mobileShellHealthPrelude } from './mobileShellHealth'
declare global { interface Window { __nexowMobileShellStatus?: { version: 1; state: 'preparing' | 'ready' | 'error'; startedAt: number } } }
export function setMobileShellState(state: 'preparing' | 'ready' | 'error') {
  window.__nexowMobileShellStatus = { version: 1, state, startedAt: state === 'preparing' ? Date.now() : window.__nexowMobileShellStatus?.startedAt ?? Date.now() }
}

/** This public page contains no private SSR data or serialized credential. Native
 * independently checks main-frame origin, current account and the requested scope. */
export async function loadNativeWidget(widgetId: string, request: Request = requestNativePersistence): Promise<NativeWidgetLaunch> {
  const proof = await request<NativeWidgetProof>('bootstrap')
  if (!proof.allowed || !proof.ownerId || proof.widgetId !== widgetId) throw new Error('Return to Nexow and choose a widget from your current account.')
  const scope = { ownerId: proof.ownerId, widgetId }
  let payload: NativeWidgetPayload, offline = false
  try { payload = await request<NativeWidgetPayload>('loadPayload', scope) }
  catch (error) {
    // Permission failures never fall back to a formerly authorized cache.
    if (!String((error as Error).message).includes('offline:')) throw error
    const cached = await request<NativeWidgetPayload | null>('readPayload', scope)
    if (!cached) throw new Error('Connect once to prepare this widget for offline use. Your saved edits are retained.')
    payload = cached; offline = true
  }
  const validShared = payload.dataSession?.viewerId === proof.ownerId && payload.id === `shared-data:${payload.dataSession.id}` && !!payload.sharedSnapshot
  if (!payload.code || (!validShared && (payload.id !== widgetId || payload.persistenceLoaded !== true))) throw new Error('Saved widget data is incomplete. Connect to refresh it before editing.')
  return { proof, payload, offline }
}

/** Remote ESM dependencies cannot be promised offline merely because WebKit may
 * have them in an HTTP cache. Keep data and give an explicit reconnect state. */
export function widgetRequiresRemoteModules(payload: Pick<WidgetEmbedPayload, 'code' | 'files'>): boolean {
  return (payload.files?.length ? payload.files : [{ path: 'index.js', code: payload.code }])
    .some(file => importsOf(file.code).some(ref => /^https?:\/\//i.test(ref.specifier)))
}

export async function prepareNativeWidgetShell(locales: readonly string[] = [BUNDLED_LOCALE]): Promise<void> {
  if (!('serviceWorker' in navigator)) throw new Error('Offline screen storage is unavailable on this device.')
  const registration = await navigator.serviceWorker.register('/embed/mobile/sw.js', { scope: '/embed/mobile/' })
  const worker = registration.active ?? registration.installing ?? registration.waiting
  if (!worker) throw new Error('Offline screen preparation did not start.')
  if (worker.state !== 'activated') await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error('Offline preparation timed out.')) }, 20_000)
    const changed = () => {
      if (worker.state === 'activated') { cleanup(); resolve() }
      if (worker.state === 'redundant') { cleanup(); reject(new Error('Offline preparation failed.')) }
    }
    const cleanup = () => { clearTimeout(timer); worker.removeEventListener('statechange', changed) }
    worker.addEventListener('statechange', changed); changed()
  })
  const resources = [...new Set([
    ...performance.getEntriesByType('resource').map(entry => entry.name)
      .filter(name => { const url = new URL(name, location.href); return url.origin === location.origin && (url.pathname.startsWith('/_nuxt/') || publicLocalePath(url)) }),
    // SSR may have supplied these messages without a resource entry. Prepare
    // them before the first close, including English's configured fallback.
    ...nativeWidgetLocaleResources(locales)
  ])]
  await new Promise<void>((resolve, reject) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => { channel.port1.close(); reject(new Error('Offline preparation is still pending. Retry while connected.')) }, 45_000)
    channel.port1.onmessage = event => {
      clearTimeout(timer); channel.port1.close()
      event.data?.ok ? resolve() : reject(new Error('The offline screen could not be saved. Your widget data is retained.'))
    }
    worker.postMessage({ type: 'warm', resources }, [channel.port2])
  })
}
