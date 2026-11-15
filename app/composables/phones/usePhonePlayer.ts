// The Genymotion web player, wrapped: one live stream per phone, in whichever
// widget view is looking at it.
//
// TRUST BOUNDARY. The player runs in the HOST document, not in a widget sandbox:
// the sandbox CSP (app/widgets/sandbox.ts) has no frame-src and allows no WebRTC,
// and never will. What crosses from widget code is a phone id, nothing else; the
// server refuses a session for a phone the caller does not own, and the token it
// hands back opens exactly one instance's stream. The player bundle itself is an
// MIT package from the device provider, loaded lazily so it costs nothing until a
// phone is actually on screen.
//
// SINGLE HOLDER. A widget's runtime is mounted more than once (the Stats tab's
// preview, the thumbnail stage) and one phone may sit in two widgets, so more
// than one PhoneEmbed can exist for a phone. Only ONE may hold the WebRTC
// session: a module-level registry hands the stream to the first on-screen mount
// and the others show "streaming in another view" with a button to take it over.
//
// READINESS comes from the player's own DOM, not its window events: its wrapper
// carries `waitingForStream` until the data channel opens and gets it back when
// the socket drops — through every internal reconnect. (Its `successConnection`
// event fires once per instance and is not sent again after a reconnect, which
// is what left the old overlay covering a live stream forever.) Its window events
// carry no instance tag, so they are only trusted while OUR stream is down.
//
// A watchdog re-opens a fresh session when a connection stays down too long, and
// gives up with an error after a few tries. A player torn down while its socket
// is still CONNECTING ignores destroy(), so torn-down players are disposed again
// a few times until they really stop.
//
// The player's lifecycle is NOT the device's. Disconnecting here never touches
// power; the server's idle save does that when nobody heartbeats — and the
// heartbeat only runs while the stream is up, the tab visible, and the viewer
// still there (`watching`).

import { computed, ref, shallowRef } from 'vue'
import type { DeviceRendererApi, DeviceRendererFactory, RendererSetupOptions } from '@genymotion/device-web-player'
import type { VmMessage } from '~/utils/phones/deviceInput'
import type { PhoneSession } from './usePhones'

export type PlayerState = 'idle' | 'loading' | 'connecting' | 'streaming' | 'reconnecting' | 'yielded' | 'error'

export type PlayerErrorCode =
  | 'load-failed'
  | 'session-failed'
  | 'bad-token'
  | 'expired'
  | 'unavailable'
  | 'shutdown'
  | 'closed'
  | 'ice-failed'

export interface PlayerError {
  code: PlayerErrorCode
  message: string
}

/** Heartbeat cadence while a stream is up; the server's idle window is minutes. */
export const PHONE_HEARTBEAT_MS = 30_000
/** A connection still down after this long gets a fresh session. */
export const PHONE_CONNECT_WATCHDOG_MS = 25_000
/** Fresh sessions tried before the player gives up with an error. */
export const PHONE_MAX_RESESSIONS = 3

type Factory = new () => DeviceRendererFactory
type PlayerModule = { DeviceRendererFactory?: Factory; default?: { DeviceRendererFactory?: Factory } }

// ---- single-holder registry (module level) -------------------------------------------

const holders = new Map<string, symbol>()
/** Bumped on every claim/release so yielded mounts re-evaluate. */
const holderRev = ref(0)

function claimHolder(phoneId: string, token: symbol): boolean {
  const current = holders.get(phoneId)
  if (current && current !== token) return false
  if (current !== token) {
    holders.set(phoneId, token)
    holderRev.value++
  }
  return true
}

function stealHolder(phoneId: string, token: symbol): void {
  holders.set(phoneId, token)
  holderRev.value++
}

function releaseHolder(phoneId: string, token: symbol): void {
  if (holders.get(phoneId) !== token) return
  holders.delete(phoneId)
  holderRev.value++
}

/** Test hook. */
export function __resetPhonePlayerRegistry(): void {
  holders.clear()
  holderRev.value++
}

let modulePromise: Promise<Factory> | null = null

/** The player logs every frame at `debug` by default (loglevel's root logger).
 *  A level the page already chose is left alone. */
function quietPlayerLogs(): void {
  try {
    if (!localStorage.getItem('loglevel')) localStorage.setItem('loglevel', 'WARN')
  } catch {
    // storage blocked: the player just stays chatty
  }
}

/** The player factory, loaded once per page. UMD, so both export shapes are tried. */
export function loadPlayerFactory(): Promise<Factory> {
  if (!modulePromise) {
    quietPlayerLogs()
    modulePromise = import('@genymotion/device-web-player')
      .then((mod) => {
        const m = mod as unknown as PlayerModule
        const factory = m.DeviceRendererFactory ?? m.default?.DeviceRendererFactory
        if (!factory) throw new Error('DeviceRendererFactory missing from the player module')
        return factory
      })
      .catch((err) => {
        modulePromise = null
        throw err
      })
  }
  return modulePromise
}

/** Test hook: inject a fake factory (or clear it). */
export function __setPlayerFactory(factory: Factory | null): void {
  modulePromise = factory ? Promise.resolve(factory) : null
}

/** Every plugin off except the input ones: the handset draws its own chrome and
 *  speaks the plugins' protocol itself (~/utils/phones/deviceInput). */
export function playerOptions(session: PhoneSession): RendererSetupOptions {
  return {
    token: session.accessToken,
    touch: true,
    mouse: true,
    keyboard: true,
    keyboardMapping: false,
    displayToolbar: false,
    floatingToolbar: false,
    baseband: false,
    battery: false,
    biometrics: false,
    camera: false,
    capture: false,
    clipboard: false,
    diskIO: false,
    fileUpload: false,
    gappsInstall: false,
    fullscreen: false,
    gamepad: false,
    gps: false,
    identifiers: false,
    microphone: false,
    navbar: false,
    network: false,
    phone: false,
    power: false,
    rotation: false,
    streamBitrate: false,
    streamResolution: false,
    volume: false,
    i18n: {}
  } as RendererSetupOptions
}

/** The player's fatal close events (window-wide, untagged). */
const FATAL_EVENTS: Record<string, PlayerErrorCode> = {
  closeWrongToken: 'bad-token',
  closeNoLongerValidToken: 'expired',
  closeServerShutdown: 'shutdown'
}

/** Is the stream inside `el` up (data channel open)? */
export function playerReady(el: HTMLElement | null): boolean {
  const wrapper = el?.querySelector('.gm-wrapper')
  return !!wrapper && !wrapper.classList.contains('waitingForStream')
}

export function usePhonePlayer(
  phoneId: () => string,
  deps: {
    session: (id: string) => Promise<PhoneSession>
    heartbeat: (id: string) => Promise<void>
  }
) {
  const token = Symbol('phone-player')
  const state = ref<PlayerState>('idle')
  const error = ref<PlayerError | null>(null)
  const api = shallowRef<DeviceRendererApi | null>(null)
  const session = shallowRef<PhoneSession | null>(null)
  const muted = ref(false)
  /** The viewer is there (not idle-prompted away). Heartbeats need it. */
  const watching = ref(true)
  const isHolder = computed(() => {
    void holderRev.value
    return holders.get(phoneId()) === token
  })
  /** True while another mount holds the stream for this phone. */
  const heldElsewhere = computed(() => {
    void holderRev.value
    const current = holders.get(phoneId())
    return !!current && current !== token
  })

  let container: HTMLElement | null = null
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null
  let watchdogTimer: ReturnType<typeof setTimeout> | null = null
  let observer: MutationObserver | null = null
  let listeners: { type: string; fn: EventListener }[] = []
  let generation = 0
  let resessions = 0
  let readyCallbacks: (() => void)[] = []

  function fail(code: PlayerErrorCode, message: string): void {
    error.value = { code, message }
    state.value = 'error'
    stopHeartbeat()
    clearWatchdog()
  }

  function clearListeners(): void {
    for (const { type, fn } of listeners) window.removeEventListener(type, fn)
    listeners = []
  }

  // ---- heartbeat: only while someone really watches ------------------------------

  function visible(): boolean {
    return typeof document === 'undefined' || document.visibilityState !== 'hidden'
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }

  async function sendHeartbeat(): Promise<void> {
    if (state.value !== 'streaming' || !visible() || !watching.value) return
    try {
      await deps.heartbeat(phoneId())
    } catch {
      // A missed heartbeat is not an error here; the server's idle window is minutes.
    }
  }

  function startHeartbeat(): void {
    stopHeartbeat()
    heartbeatTimer = setInterval(() => { void sendHeartbeat() }, PHONE_HEARTBEAT_MS)
  }

  // ---- readiness + watchdog --------------------------------------------------------

  function clearWatchdog(): void {
    if (watchdogTimer) clearTimeout(watchdogTimer)
    watchdogTimer = null
  }

  function armWatchdog(gen: number): void {
    clearWatchdog()
    watchdogTimer = setTimeout(() => {
      if (gen !== generation || state.value === 'streaming') return
      if (resessions >= PHONE_MAX_RESESSIONS) {
        fail('unavailable', 'The stream did not come up')
        releaseHolder(phoneId(), token)
        return
      }
      resessions++
      if (container) void open(container, { keepResessions: true })
    }, PHONE_CONNECT_WATCHDOG_MS)
  }

  function evaluate(gen: number): void {
    if (gen !== generation || state.value === 'error' || state.value === 'idle' || state.value === 'yielded') return
    if (playerReady(container)) {
      if (state.value === 'streaming') return
      state.value = 'streaming'
      error.value = null
      resessions = 0
      clearWatchdog()
      startHeartbeat()
      void sendHeartbeat()
      for (const cb of readyCallbacks) {
        try {
          cb()
        } catch {
          // a ready hook must never break the stream
        }
      }
    } else if (state.value === 'streaming') {
      // The socket dropped; the player retries it itself. Give it a while.
      state.value = 'reconnecting'
      stopHeartbeat()
      armWatchdog(gen)
    }
  }

  // ---- disposal (also of players that ignored the first destroy) --------------------

  function disposeApi(old: DeviceRendererApi | null): void {
    if (!old) return
    const kill = () => {
      try {
        old.VM_communication.disconnect()
      } catch {
        // already gone
      }
    }
    kill()
    // destroy() is a no-op while the socket is CONNECTING; ask again once it opened.
    for (const ms of [1500, 4000, 10_000]) setTimeout(kill, ms)
  }

  function teardownPlayer(): void {
    disposeApi(api.value)
    api.value = null
    observer?.disconnect()
    observer = null
    clearListeners()
    stopHeartbeat()
    clearWatchdog()
    if (container) container.replaceChildren()
  }

  async function open(el: HTMLElement, opts: { keepResessions?: boolean } = {}): Promise<void> {
    const id = phoneId()
    if (!claimHolder(id, token)) {
      state.value = 'yielded'
      return
    }
    const gen = ++generation
    container = el
    teardownPlayer()
    if (!opts.keepResessions) resessions = 0
    error.value = null
    state.value = 'loading'

    let factory: Factory
    try {
      factory = await loadPlayerFactory()
    } catch (err) {
      if (gen !== generation) return
      fail('load-failed', err instanceof Error ? err.message : String(err))
      releaseHolder(id, token)
      return
    }
    if (gen !== generation) return

    let next: PhoneSession
    try {
      next = await deps.session(id)
    } catch (err) {
      if (gen !== generation) return
      fail('session-failed', err instanceof Error ? err.message : String(err))
      releaseHolder(id, token)
      return
    }
    if (gen !== generation || !container) return
    session.value = next

    state.value = 'connecting'
    const on = (type: string, fn: EventListener) => {
      window.addEventListener(type, fn)
      listeners.push({ type, fn })
    }
    for (const [type, code] of Object.entries(FATAL_EVENTS)) {
      on(type, () => {
        // Untagged: another phone's player may have sent it. Ours is fine if up.
        if (gen !== generation || playerReady(container)) return
        if (code === 'expired' && resessions < PHONE_MAX_RESESSIONS) {
          resessions++
          if (container) void open(container, { keepResessions: true })
          return
        }
        fail(code, type)
        releaseHolder(id, token)
      })
    }
    on('iceConnectionState', (e) => {
      if (gen !== generation) return
      const detail = (e as CustomEvent<{ msg?: unknown } | unknown>).detail
      const msg = typeof detail === 'object' && detail ? (detail as { msg?: unknown }).msg : detail
      if (msg === 'failed' && state.value === 'streaming') {
        state.value = 'reconnecting'
        stopHeartbeat()
        armWatchdog(gen)
      }
    })

    try {
      api.value = new factory().setupRenderer(container as HTMLDivElement, next.webrtcUrl, playerOptions(next))
    } catch (err) {
      if (gen !== generation) return
      fail('session-failed', err instanceof Error ? err.message : String(err))
      clearListeners()
      releaseHolder(id, token)
      return
    }
    if (muted.value) {
      try {
        api.value.media.mute()
      } catch {
        // older player without media api
      }
    }
    if (typeof MutationObserver !== 'undefined') {
      observer = new MutationObserver(() => evaluate(gen))
      observer.observe(container, { subtree: true, attributes: true, attributeFilter: ['class'], childList: true })
    }
    armWatchdog(gen)
    evaluate(gen)
  }

  /** Open (or re-open) the session into `el`. Claims the holder slot; when another
   *  mount has it, lands on `yielded` and does nothing else. */
  function connect(el: HTMLElement): Promise<void> {
    return open(el)
  }

  /** Tear the player down and give the slot up. Never touches the device. */
  function disconnect(): void {
    generation++
    teardownPlayer()
    releaseHolder(phoneId(), token)
    container = null
    session.value = null
    if (state.value !== 'error') state.value = 'idle'
  }

  /** Take the stream from whichever mount has it; the other sees `heldElsewhere`
   *  flip and tears itself down. */
  async function takeOver(el: HTMLElement): Promise<void> {
    stealHolder(phoneId(), token)
    await open(el)
  }

  /** Send raw player messages (keys, rotate, clipboard). False when the stream is
   *  not up — the device would silently drop them. */
  function send(messages: VmMessage[]): boolean {
    if (state.value !== 'streaming' || !api.value) return false
    try {
      for (const m of messages) api.value.VM_communication.sendData(m as never)
      return true
    } catch {
      return false
    }
  }

  /** Push baseband lines (an incoming SMS, the SIM's number). False when the
   *  stream is not up — the caller keeps the message queued. */
  function inject(commands: string | string[]): boolean {
    const lines = Array.isArray(commands) ? commands : [commands]
    if (!lines.length) return true
    return send([{ channel: 'baseband', messages: lines }])
  }

  function setMuted(next: boolean): void {
    muted.value = next
    try {
      if (next) api.value?.media.mute()
      else api.value?.media.unmute()
    } catch {
      // the player without its media api: the <video> element still obeys
      const video = container?.querySelector('video')
      if (video) video.muted = next
    }
  }

  /** The stream's <video>, for a screenshot. */
  function video(): HTMLVideoElement | null {
    return (container?.querySelector('video') as HTMLVideoElement | null) ?? null
  }

  /** Run `cb` every time the stream comes up (first connect AND every reconnect). */
  function onReady(cb: () => void): () => void {
    readyCallbacks.push(cb)
    return () => { readyCallbacks = readyCallbacks.filter((c) => c !== cb) }
  }

  function setWatching(next: boolean): void {
    watching.value = next
    if (next) void sendHeartbeat()
  }

  return {
    state,
    error,
    session,
    muted,
    watching,
    isHolder,
    heldElsewhere,
    connect,
    disconnect,
    takeOver,
    send,
    inject,
    setMuted,
    video,
    onReady,
    setWatching,
    sendHeartbeat
  }
}
