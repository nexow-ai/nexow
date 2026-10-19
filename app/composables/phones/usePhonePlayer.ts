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
// The player's lifecycle is NOT the device's. Disconnecting here never touches
// power; the server's idle save does that when nobody heartbeats.

import { computed, ref, shallowRef } from 'vue'
import type { DeviceRendererApi, DeviceRendererFactory, RendererSetupOptions } from '@genymotion/device-web-player'
import type { PhoneSession } from './usePhones'

export type PlayerState = 'idle' | 'loading' | 'connecting' | 'streaming' | 'yielded' | 'error'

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

/** The player factory, loaded once per page. UMD, so both export shapes are tried. */
export function loadPlayerFactory(): Promise<Factory> {
  if (!modulePromise) {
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

/** Every plugin off except the input ones; the overlay draws its own chrome. */
export function playerOptions(session: PhoneSession): RendererSetupOptions {
  return {
    token: session.accessToken,
    template: 'renderer_minimal',
    touch: true,
    mouse: true,
    keyboard: true,
    keyboardMapping: false,
    displayToolbar: false,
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
  }
}

/** The player's own close events, dispatched on `window` with no instance tag. */
const CLOSE_EVENTS: Record<string, PlayerErrorCode | 'retry'> = {
  closeWrongToken: 'bad-token',
  closeNoLongerValidToken: 'expired',
  closeServerShutdown: 'shutdown',
  closeConnectionUnavailable: 'retry',
  closeConnection: 'closed',
  defaultCloseConnection: 'closed'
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
  let listeners: { type: string; fn: EventListener }[] = []
  let resessioned = false
  let generation = 0

  function fail(code: PlayerErrorCode, message: string): void {
    error.value = { code, message }
    state.value = 'error'
  }

  function clearListeners(): void {
    for (const { type, fn } of listeners) window.removeEventListener(type, fn)
    listeners = []
  }

  function stopHeartbeat(): void {
    if (heartbeatTimer) clearInterval(heartbeatTimer)
    heartbeatTimer = null
  }

  async function sendHeartbeat(): Promise<void> {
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

  function teardownPlayer(): void {
    try {
      api.value?.VM_communication.disconnect()
    } catch {
      // The player throws when the socket is already gone.
    }
    api.value = null
    clearListeners()
    stopHeartbeat()
    if (container) container.replaceChildren()
  }

  /** Open (or re-open) the session into `el`. Claims the holder slot; when another
   *  mount has it, lands on `yielded` and does nothing else. */
  async function connect(el: HTMLElement): Promise<void> {
    const id = phoneId()
    if (!claimHolder(id, token)) {
      state.value = 'yielded'
      return
    }
    const gen = ++generation
    container = el
    teardownPlayer()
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

    let session: PhoneSession
    try {
      session = await deps.session(id)
    } catch (err) {
      if (gen !== generation) return
      fail('session-failed', err instanceof Error ? err.message : String(err))
      releaseHolder(id, token)
      return
    }
    if (gen !== generation || !container) return

    state.value = 'connecting'
    const on = (type: string, fn: EventListener) => {
      window.addEventListener(type, fn)
      listeners.push({ type, fn })
    }
    on('successConnection', () => {
      if (gen !== generation) return
      state.value = 'streaming'
      resessioned = false
    })
    for (const [type, outcome] of Object.entries(CLOSE_EVENTS)) {
      on(type, () => {
        if (gen !== generation) return
        if (state.value !== 'connecting' && state.value !== 'streaming') return
        if (outcome === 'retry') {
          // The player retries the socket itself every few seconds.
          state.value = 'connecting'
          return
        }
        if (outcome === 'expired' && !resessioned) {
          // One automatic re-session on an expired token.
          resessioned = true
          if (container) void connect(container)
          return
        }
        fail(outcome, type)
      })
    }
    on('iceConnectionState', (e) => {
      if (gen !== generation) return
      const detail = (e as CustomEvent<unknown>).detail
      if (detail === 'failed' && state.value === 'streaming') fail('ice-failed', 'iceConnectionState: failed')
    })

    try {
      api.value = new factory().setupRenderer(container as HTMLDivElement, session.webrtcUrl, playerOptions(session))
    } catch (err) {
      if (gen !== generation) return
      fail('session-failed', err instanceof Error ? err.message : String(err))
      clearListeners()
      releaseHolder(id, token)
      return
    }
    startHeartbeat()
    void sendHeartbeat()
  }

  /** Tear the player down and give the slot up. Never touches the device. */
  function disconnect(): void {
    generation++
    teardownPlayer()
    releaseHolder(phoneId(), token)
    container = null
    if (state.value !== 'error') state.value = 'idle'
  }

  /** Take the stream from whichever mount has it; the other sees `heldElsewhere`
   *  flip and tears itself down. */
  async function takeOver(el: HTMLElement): Promise<void> {
    stealHolder(phoneId(), token)
    await connect(el)
  }

  /** Push one baseband command (an incoming SMS) into the device. False when the
   *  stream is not up — the caller keeps the message queued. */
  function inject(command: string): boolean {
    if (state.value !== 'streaming' || !api.value) return false
    try {
      api.value.VM_communication.sendData({ channel: 'baseband', messages: [command] })
      return true
    } catch {
      return false
    }
  }

  return { state, error, isHolder, heldElsewhere, connect, disconnect, takeOver, inject, sendHeartbeat }
}
