// What an installed widget does from launch until it is running, or says why it can't.
//
// The rules that shape this, each of which has a test:
//
//   - The runtime never mounts without a token. With none it would write state to this
//     host's IndexedDB, where nothing would ever read it back, and edits would vanish.
//   - Cached state may be older than the server's. Writes wait on a gate until the server
//     has been asked, and a drift remounts with fresh data and drops what was waiting.
//   - A token refresh changes a prop and never remounts. Only a different account does.
//   - A link only signs a browser in silently when that can't change whose account it's on: the
//     same account as last time here, or the very first launch of an installed app in empty
//     storage. Its `kind` can't decide this: whoever makes a link chooses it, so a stranger's
//     link could otherwise sign someone's browser in to the stranger's account unasked.

import type { Session } from '@supabase/supabase-js'
import type { WidgetAppPayload } from '~~/server/utils/widgetApp'
import { acceptCookieConsent, hasCookieConsent } from '~/utils/cookieConsent'
import { safeLocalSet } from '~/utils/persistence/safeStorage'
import { isStandalonePwa } from '~/native/capabilities'
import { onSecondFactorCleared } from '~/composables/account/useMfa'
import {
  dismissWidgetAppSplash,
  dropCachedWidgetApp,
  lastWidgetAppUser,
  readCachedWidgetApp,
  readWidgetAppSplash,
  rememberWidgetAppUser,
  saveWidgetAppSplash,
  writeCachedWidgetApp
} from '~/widgets/pwa/payloadCache'
import { WIDGET_APP_TICKET_RE } from '~/widgets/pwa/contract'

export type WidgetAppView =
  | 'starting'
  /** Asks before a link signs this device in. */
  | 'confirm'
  | 'signin'
  /** Signed in, but the account still owes its second factor. */
  | 'stepup'
  /** In a browser: the page that offers the install, with the widget running behind it. */
  | 'install'
  /** In the installed app. */
  | 'run'
  /** The widget is gone. */
  | 'removed'
  /** The owner's IP or country rules refused this device. */
  | 'blocked'
  | 'offline'
  | 'failed'

export interface WidgetAppTicketPeek {
  widgetId: string
  ownerId: string
  kind: 'same-device' | 'other-device' | 'launch'
  expiresAt: string
  title: string
  accent: string | null
  iconUrl: string | null
  account: string | null
}

export const CACHED_START_GRACE_MS = 600
const SESSION_DEADLINE_MS = 4000
const REVALIDATE_EVERY_MS = 60_000

/** Keeps a real token flowing to the bridge in token mode while none is available yet. Only
 *  reached offline, where every call fails on the network anyway and writes wait on the gate. */
const OFFLINE_TOKEN = 'offline'

function statusOf(error: unknown): number {
  return Number((error as { statusCode?: number; status?: number })?.statusCode ?? (error as { status?: number })?.status ?? 0)
}

function isNetworkFailure(error: unknown): boolean {
  return statusOf(error) === 0
}

function dataOf(error: unknown): Record<string, unknown> {
  return ((error as { data?: { data?: Record<string, unknown> } })?.data?.data ?? {}) as Record<string, unknown>
}

function createGate() {
  let open!: () => void
  let drop!: (reason: Error) => void
  const promise = new Promise<void>((resolve, reject) => {
    open = resolve
    drop = reject
  })
  // A write that was waiting handles this itself. With none waiting it isn't an error.
  promise.catch(() => undefined)
  return { promise, open, drop }
}

/** Read and clear whatever a link brought with it, so neither reload nor history replays it. */
function takeLaunchParams(): { ticket: string | null; launch: boolean; install: boolean } {
  const url = new URL(window.location.href)
  const hash = new URLSearchParams(url.hash.replace(/^#/, ''))
  const fromHash = hash.get('t')
  // The Android intent path can't carry a fragment, so it uses ?t= (see androidChromeIntent).
  const fromQuery = url.searchParams.get('t')
  const launch = url.searchParams.get('launch')
  const ticket = [fromHash, fromQuery, launch].find((value) => value && WIDGET_APP_TICKET_RE.test(value)) ?? null
  if ((hash.get('c') ?? url.searchParams.get('c')) === '1' && !hasCookieConsent()) acceptCookieConsent()
  const install = url.searchParams.get('install') === '1'
  // `d` was already read by plugins/00.widget-app-session. Nothing here stays in the address bar.
  for (const key of ['t', 'c', 'd', 'launch']) url.searchParams.delete(key)
  url.hash = ''
  window.history.replaceState(window.history.state, '', url.toString())
  return { ticket, launch: !!launch && ticket === launch, install }
}

export function useWidgetAppLaunch(widgetId: Ref<string>) {
  const client = useSupabaseClient()
  const session = useSupabaseSession()
  const accounts = useAccounts()
  const { openAuth } = useAuthModal()

  const view = ref<WidgetAppView>('starting')
  const widget = shallowRef<WidgetAppPayload | null>(null)
  /** Bumps to remount the runtime. Never on a token refresh. */
  const runKey = ref(0)
  const fromCache = ref(false)
  const offline = ref(false)
  const peek = shallowRef<WidgetAppTicketPeek | null>(null)
  const confirming = ref(false)
  const writeGate = shallowRef<Promise<void> | null>(null)
  const standalone = ref(false)
  let gate: ReturnType<typeof createGate> | null = null
  let wantsInstall = false
  let pendingTicket: string | null = null
  let lastRevalidated = 0
  let disposed = false
  let run = 0
  let currentUser: string | null = null
  const ownerId = ref<string | null>(null)

  // The live token, or a stand-in while offline. Read by the bridge per call.
  const token = computed(() => (session.value as { access_token?: string } | null)?.access_token || (offline.value ? OFFLINE_TOKEN : null))

  function ready(): void {
    view.value = standalone.value && !wantsInstall ? 'run' : 'install'
    // In the installed window the splash stays until the widget itself has appeared.
    if (view.value === 'install') dismissWidgetAppSplash()
  }

  function showWithoutWidget(next: WidgetAppView): void {
    view.value = next
    dismissWidgetAppSplash()
  }

  /** The current session, null if there definitely isn't one, undefined if we can't tell
   *  (offline, or auth didn't answer in time). */
  async function readSession(): Promise<Session | null | undefined> {
    if (!navigator.onLine) return undefined
    const answer = client.auth.getSession().then(({ data }) => data.session).catch(() => undefined)
    const timeout = new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), SESSION_DEADLINE_MS))
    return await Promise.race([answer, timeout])
  }

  function adoptAppearance(appearance: unknown): void {
    if (typeof appearance !== 'string' || !appearance) return
    try {
      if (localStorage.getItem('nexow-appearance') === appearance) return
    } catch {
      return
    }
    safeLocalSet('nexow-appearance', appearance)
    useAppearance().reloadPrefsFromStorage()
  }

  /** Keep what the first frame of the next launch paints up to date. */
  async function rememberSplash(payload: WidgetAppPayload): Promise<void> {
    const pwa = payload.pwa
    if (!pwa) return
    const saved = readWidgetAppSplash(payload.id)
    if (saved && saved.accent === pwa.accent && saved.name === pwa.name && saved.icon && saved.at === pwa.updatedAt) return
    try {
      const blob = await (await fetch(pwa.icons.any192)).blob()
      const icon = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(String(reader.result))
        reader.onerror = () => reject(reader.error)
        reader.readAsDataURL(blob)
      })
      saveWidgetAppSplash(payload.id, { accent: pwa.accent, icon, name: pwa.name, at: pwa.updatedAt })
    } catch {
      saveWidgetAppSplash(payload.id, { accent: pwa.accent, icon: '', name: pwa.name, at: pwa.updatedAt })
    }
  }

  function afterFreshPayload(userId: string, payload: WidgetAppPayload): void {
    void writeCachedWidgetApp(userId, payload)
    void rememberSplash(payload)
    adoptAppearance(payload.appearance)
  }

  /**
   * Ask the server. 'fresh' means there's current data on screen, 'kept' that the network failed
   * and the on-device copy has to do, and false that the launch can't continue.
   */
  async function revalidate(userId: string, sequence: number, copy: WidgetAppPayload | null): Promise<'fresh' | 'kept' | false> {
    let fresh: WidgetAppPayload
    try {
      fresh = await $fetch<WidgetAppPayload>(`/api/widget-app/${encodeURIComponent(widgetId.value)}`, { cache: 'no-store' })
    } catch (error) {
      if (sequence !== run || disposed) return false
      const status = statusOf(error)
      if (status === 401) {
        gate?.drop(new Error('Signed out'))
        widget.value = null
        showWithoutWidget('signin')
        return false
      }
      if (status === 403 && dataOf(error).stepUp) {
        gate?.drop(new Error('Second factor required'))
        widget.value = null
        showWithoutWidget('stepup')
        openAuth('mfa')
        return false
      }
      if (status === 403 && dataOf(error).blocked) {
        gate?.drop(new Error('Blocked'))
        widget.value = null
        showWithoutWidget('blocked')
        return false
      }
      if (status === 404) {
        gate?.drop(new Error('Removed'))
        widget.value = null
        void dropCachedWidgetApp(userId, widgetId.value)
        showWithoutWidget('removed')
        return false
      }
      // Still working from the on-device copy, and writes keep waiting for a reconnect.
      if (copy) {
        offline.value = isNetworkFailure(error)
        return 'kept'
      }
      showWithoutWidget(isNetworkFailure(error) ? 'offline' : 'failed')
      return false
    }
    if (sequence !== run || disposed) return false

    offline.value = false
    fromCache.value = false
    lastRevalidated = Date.now()
    afterFreshPayload(userId, fresh)

    // What's on screen right now, read only after the fetch: the copy may have gone up while
    // this was in the air, or may never have been shown at all.
    const shown = widget.value
    const drifted = !!shown && (
      shown.versionId !== fresh.versionId
      || shown.stateUpdatedAt !== fresh.stateUpdatedAt
      || shown.storeUpdatedAt !== fresh.storeUpdatedAt
    )
    if (drifted) {
      // Anything the running instance queued was based on stale data.
      gate?.drop(new Error('Superseded by newer data'))
      runKey.value++
    } else {
      gate?.open()
    }
    gate = null
    writeGate.value = null
    // Without a drift this carries the identity and manifest link forward, with no remount.
    widget.value = fresh
    return 'fresh'
  }

  async function start(): Promise<void> {
    const sequence = ++run
    let liveSession = await readSession()
    if (sequence !== run || disposed) return

    if (liveSession === null) {
      const last = lastWidgetAppUser()
      if (last && await accounts.restoreSealedSession(last)) liveSession = await readSession()
      if (sequence !== run || disposed) return
    }
    if (liveSession === null) {
      showWithoutWidget('signin')
      return
    }
    // The auth event that replaces the launch placeholder can arrive just after this, and the
    // runtime shouldn't wait for it when we already hold the real session.
    if (liveSession && !(session.value as { access_token?: string } | null)?.access_token) {
      session.value = liveSession as never
    }

    const userId = liveSession?.user.id ?? lastWidgetAppUser()
    if (!userId) {
      showWithoutWidget('offline')
      return
    }
    currentUser = userId
    ownerId.value = userId
    await rememberWidgetAppUser(userId)
    void useCredits().load().catch(() => undefined)

    const cached = await readCachedWidgetApp<WidgetAppPayload>(userId, widgetId.value)
    if (sequence !== run || disposed) return

    if (liveSession === undefined) {
      // Offline, or auth is stalled. The on-device copy is all there is for now.
      offline.value = true
      if (!cached) {
        showWithoutWidget('offline')
        return
      }
      gate = createGate()
      writeGate.value = gate.promise
      widget.value = cached
      fromCache.value = true
      ready()
      return
    }

    if (!cached) {
      if (await revalidate(userId, sequence, null)) ready()
      return
    }

    // Prefer fresh data if it comes quickly: a good connection then never shows old state or
    // a visible restart. A slow one gets the on-device copy almost immediately.
    gate = createGate()
    writeGate.value = gate.promise
    const outcome = await Promise.race([
      revalidate(userId, sequence, cached),
      new Promise<null>((resolve) => window.setTimeout(() => resolve(null), CACHED_START_GRACE_MS))
    ])
    if (sequence !== run || disposed || outcome === false) return
    if (outcome !== 'fresh') {
      widget.value = cached
      fromCache.value = true
    }
    ready()
  }

  /** Use up a link, then carry on as a signed-in launch. */
  async function redeem(ticket: string): Promise<void> {
    confirming.value = true
    try {
      const answer = await $fetch<{ tokenHash: string; type: string }>('/api/widget-app/tickets/redeem', {
        method: 'POST',
        body: { ticket }
      })
      const { error } = await client.auth.verifyOtp({ token_hash: answer.tokenHash, type: answer.type as never })
      if (error) throw error
    } catch (error) {
      if (statusOf(error) === 403 && dataOf(error).blocked) {
        showWithoutWidget('blocked')
        return
      }
      // A dead link is not a dead end: they can still sign in by hand.
      if (isNetworkFailure(error)) {
        showWithoutWidget('offline')
        return
      }
    } finally {
      confirming.value = false
      pendingTicket = null
    }
    await start()
  }

  /** The owner confirmed that this link should sign this device in. */
  async function acceptLink(): Promise<void> {
    if (pendingTicket) await redeem(pendingTicket)
  }

  /** Keep this device's current state: drop the link and carry on without it. */
  async function declineLink(): Promise<void> {
    pendingTicket = null
    peek.value = null
    await start()
  }

  async function begin(): Promise<void> {
    standalone.value = isStandalonePwa()
    const { ticket, launch, install } = takeLaunchParams()
    wantsInstall = install
    if (!ticket) return start()

    const existing = await readSession()
    let details: WidgetAppTicketPeek | null = null
    try {
      details = await $fetch<WidgetAppTicketPeek>('/api/widget-app/tickets/peek', { method: 'POST', body: { ticket } })
    } catch {
      // Spent, expired or malformed. An installed iOS app reopens its start_url forever, and
      // that link is long dead by then, so this is the normal case rather than an error.
    }
    if (!details || details.widgetId !== widgetId.value) return start()
    peek.value = details
    pendingTicket = ticket

    // Already signed in as the link's owner, so there's nothing for the link to do. An
    // installed iOS app lands here on every launch while its ticket is still live.
    if (existing?.user.id === details.ownerId) {
      pendingTicket = null
      peek.value = null
      return start()
    }
    // `existing` is undefined when auth stalled, which is "can't tell", so that asks too.
    const last = lastWidgetAppUser()
    const sameAccountAsLastTime = last === details.ownerId
    const firstLaunchOfInstalledApp = details.kind === 'launch' && standalone.value && launch && !last
    const mustAsk = existing !== null || !(sameAccountAsLastTime || firstLaunchOfInstalledApp)
    if (mustAsk) {
      showWithoutWidget('confirm')
      return
    }
    await redeem(ticket)
  }

  /** Bring in a version edited elsewhere, when the app comes back to the foreground. */
  async function onVisible(): Promise<void> {
    if (document.visibilityState !== 'visible' || !currentUser || !widget.value) return
    if (Date.now() - lastRevalidated < REVALIDATE_EVERY_MS) return
    lastRevalidated = Date.now()
    try {
      const head = await $fetch<{ versionId: string | null }>(`/api/widget-app/${encodeURIComponent(widgetId.value)}?head=1`, { cache: 'no-store' })
      if (head.versionId && head.versionId !== widget.value?.versionId) {
        const sequence = run
        const fresh = await $fetch<WidgetAppPayload>(`/api/widget-app/${encodeURIComponent(widgetId.value)}`, { cache: 'no-store' })
        if (sequence !== run || disposed) return
        afterFreshPayload(currentUser, fresh)
        widget.value = fresh
        runKey.value++
      }
      offline.value = false
    } catch (error) {
      if (isNetworkFailure(error)) offline.value = !navigator.onLine
    }
  }

  function onOnline(): void {
    if (!currentUser) return
    // Back on the network with cached state still unconfirmed: settle it now.
    if (gate || view.value === 'offline') void start()
    else offline.value = false
  }
  function onOffline(): void {
    offline.value = true
  }

  // Account changes only. A refresh keeps the same account, so it never reaches this.
  const signedInUser = computed(() => (session.value as { user?: { id?: string } } | null)?.user?.id ?? null)
  watch(signedInUser, (next) => {
    if (next && (view.value === 'signin' || view.value === 'stepup' || (currentUser && next !== currentUser))) {
      if (currentUser && next !== currentUser) {
        gate?.drop(new Error('Account changed'))
        gate = null
        writeGate.value = null
        widget.value = null
        runKey.value++
      }
      void start()
    }
  })

  let stopSecondFactor: (() => void) | undefined
  onMounted(() => {
    stopSecondFactor = onSecondFactorCleared(() => {
      if (view.value === 'stepup') void start()
    })
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', onOnline)
    window.addEventListener('offline', onOffline)
    void begin()
  })
  onBeforeUnmount(() => {
    disposed = true
    run++
    stopSecondFactor?.()
    document.removeEventListener('visibilitychange', onVisible)
    window.removeEventListener('online', onOnline)
    window.removeEventListener('offline', onOffline)
  })

  return {
    view,
    widget,
    runKey,
    token,
    ownerId,
    writeGate,
    fromCache,
    offline,
    peek,
    confirming,
    standalone,
    acceptLink,
    declineLink,
    retry: start,
    openSignIn: () => openAuth(),
    openStepUp: () => openAuth('mfa')
  }
}
