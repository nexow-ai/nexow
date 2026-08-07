// @vitest-environment node
//
// The two behaviours that only exist in the composable layer:
//
//   CROSS-TAB — one PIN entry unlocks the whole browser session, "Lock now"
//   locks every tab, and a rotation makes siblings re-read the keyring. Two
//   "tabs" are two module instances (vi.resetModules) over one shared IndexedDB
//   and one shared fake BroadcastChannel — which is what a second tab actually
//   is: separate memory, same disk, same channel.
//
//   AUTO-LOCK — idle past the timeout locks. The subtlety is that tabs share a
//   lock but not activity, so a forgotten background tab must not lock the tab
//   being used; sibling activity pings keep the idle clock honest.
//
// happy-dom's own BroadcastChannel can't be trusted under the full suite (see
// crossTab.test.ts), and this module assigns `onmessage` rather than using
// addEventListener, so the fake supports both.

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'

class FakeBroadcastChannel {
  static groups = new Map<string, Set<FakeBroadcastChannel>>()
  name: string
  onmessage: ((e: MessageEvent) => void) | null = null
  private listeners = new Set<(e: MessageEvent) => void>()
  constructor(name: string) {
    this.name = name
    let g = FakeBroadcastChannel.groups.get(name)
    if (!g) FakeBroadcastChannel.groups.set(name, (g = new Set()))
    g.add(this)
  }
  postMessage(data: unknown) {
    for (const peer of FakeBroadcastChannel.groups.get(this.name) ?? []) {
      if (peer === this) continue
      const e = { data } as MessageEvent
      peer.onmessage?.(e)
      for (const l of peer.listeners) l(e)
    }
  }
  addEventListener(_t: 'message', cb: (e: MessageEvent) => void) {
    this.listeners.add(cb)
  }
  removeEventListener(_t: 'message', cb: (e: MessageEvent) => void) {
    this.listeners.delete(cb)
  }
  close() {
    FakeBroadcastChannel.groups.get(this.name)?.delete(this)
    this.listeners.clear()
    this.onmessage = null
  }
}

// The composable reaches for these; neither is under test here.
vi.mock('~/sync/mode', () => ({ isCloudMode: () => false }))
vi.mock('~/sync/vaultCache', () => ({ resetVaultSecretsCache: vi.fn() }))
vi.mock('~/composables/codegen/useApiKey', () => ({
  useApiKey: () => ({ reloadFromStorage: vi.fn() })
}))
vi.mock('~/composables/connections/useConnections', () => ({
  useConnections: () => ({ reloadFromStorage: vi.fn(async () => {}) })
}))
vi.mock('~/composables/account/useAccounts', () => ({
  useAccounts: () => ({ syncActiveSession: vi.fn(async () => {}) })
}))

type LockModule = typeof import('~/composables/account/useAppLock')
type VaultModule = typeof import('~/utils/security/deviceVault')

/** One browser tab: its own module instances, the process-wide IndexedDB. */
interface Tab {
  lock: ReturnType<LockModule['useAppLock']>
  vault: VaultModule
  /** Node has no window, so gestures arrive through the module's test hook. */
  act: LockModule['__noteAppLockActivityForTests']
}

async function openTab(): Promise<Tab> {
  vi.resetModules()
  const vault = await import('~/utils/security/deviceVault')
  vault.__resetDeviceVaultForTests(1000)
  const mod = await import('~/composables/account/useAppLock')
  mod.__resetAppLockForTests()
  return { lock: mod.useAppLock(), vault, act: mod.__noteAppLockActivityForTests }
}

/** Let the composable's async init/refresh chains settle. They interleave
 *  IndexedDB reads with WebCrypto, so microtask flushes alone aren't enough —
 *  each round has to yield a real macrotask. */
const settle = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
}

/** Fake ONLY what the idle logic reads. fake-indexeddb drives itself with
 *  setTimeout/setImmediate, so faking those deadlocks every keyring call. */
const useIdleClock = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })

/** Advance the idle clock, letting async work in between actually run. */
async function idle(ms: number): Promise<void> {
  vi.advanceTimersByTime(ms)
  await settle()
}

beforeEach(() => {
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
  FakeBroadcastChannel.groups.clear()
  // Typed so the methods' `this` resolves; in a bare object literal `this` is `{}`
  // and every `this._v` read fails to compile.
  const store: { _v: Map<string, string>, getItem(k: string): string | null, setItem(k: string, v: string): void, removeItem(k: string): void } = {
    _v: new Map<string, string>(),
    getItem(k: string) {
      return this._v.get(k) ?? null
    },
    setItem(k: string, v: string) {
      this._v.set(k, v)
    },
    removeItem(k: string) {
      this._v.delete(k)
    }
  }
  vi.stubGlobal('localStorage', store)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('App Lock across tabs', () => {
  it('a second tab unlocks from a sibling instead of demanding the PIN again', async () => {
    const a = await openTab()
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()
    expect(a.lock.status.value).toBe('unlocked')

    // A NEW tab opens against the same (locked-at-rest) keyring.
    const b = await openTab()
    expect(await b.vault.vaultLocked()).toBe(true)
    b.lock.initAppLock()
    await settle()

    // Its 'hello' drew the key out of tab A — no second PIN entry.
    expect(b.lock.status.value).toBe('unlocked')
    expect(await b.vault.vaultLocked()).toBe(false)
  })

  it('"Lock now" in one tab locks the others', async () => {
    const a = await openTab()
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()

    const b = await openTab()
    b.lock.initAppLock()
    await settle()
    expect(b.lock.status.value).toBe('unlocked')

    await a.lock.lockNow()
    await settle()
    expect(a.lock.status.value).toBe('locked')
    expect(b.lock.status.value).toBe('locked')
    expect(await b.vault.vaultLocked()).toBe(true)
  })

  it('turning App Lock off in one tab clears the glass in the others', async () => {
    const a = await openTab()
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()

    const b = await openTab()
    b.lock.initAppLock()
    await settle()

    expect((await a.lock.disable('1234')).ok).toBe(true)
    await settle()
    expect(a.lock.status.value).toBe('disabled')
    expect(b.lock.status.value).toBe('disabled')
  })
})

// A lock that only hides the UI would leave the two agentic loops streaming to the
// model provider and calling tools on the user's behalf from behind the glass. Both
// are aborted, in the tab that locked AND in the siblings it tells — the cross-tab
// path is the one that runs outside a Nuxt context, so it's the one that breaks
// quietly. Each tab's registries are its own module instances (vi.resetModules), so
// they're imported before the next openTab() takes the cache away.
describe('locking stops the agentic loops', () => {
  it('aborts in-flight Copilot turns and agent test runs in every tab', async () => {
    const a = await openTab()
    const aCopilot = await import('~/copilot/copilotSessions')
    const aAgents = await import('~/agents/runControllers')
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()

    const b = await openTab()
    const bCopilot = await import('~/copilot/copilotSessions')
    const bAgents = await import('~/agents/runControllers')
    b.lock.initAppLock()
    await settle()
    expect(b.lock.status.value).toBe('unlocked')

    const aTurn = new AbortController()
    const aRun = new AbortController()
    const session = aCopilot.ensureSession('c1', {
      messages: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] }]
    })
    session.controller = aTurn
    aAgents.setAgentRunController('agent-1', aRun)

    const bTurn = new AbortController()
    const bRun = new AbortController()
    bCopilot.ensureSession('c2').controller = bTurn
    bAgents.setAgentRunController('agent-2', bRun)

    await a.lock.lockNow()
    await settle()

    expect(aTurn.signal.aborted).toBe(true)
    expect(aRun.signal.aborted).toBe(true)
    // The sibling learned about the lock over the channel, with no Nuxt context.
    expect(bTurn.signal.aborted).toBe(true)
    expect(bRun.signal.aborted).toBe(true)

    // Abort, not discard: the conversation and its transcript survive, so the user
    // comes back to a truncated turn they can re-send rather than an empty panel.
    expect(aCopilot.getSession('c1')).toBe(session)
    expect(session.messages.value).toHaveLength(1)
  })
})

describe('auto-lock', () => {
  it('locks after the inactivity timeout, and not before', async () => {
    useIdleClock()
    const a = await openTab()
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()
    await a.lock.setAutoLock(60_000)
    await settle()
    expect(a.lock.autoLockMs.value).toBe(60_000)
    expect(a.lock.status.value).toBe('unlocked')

    // Well inside the window: still open.
    await idle(45_000)
    expect(a.lock.status.value).toBe('unlocked')

    // Past it: the idle tick locks.
    await idle(30_000)
    expect(a.lock.status.value).toBe('locked')
  })

  it('never locks when the timeout is off', async () => {
    useIdleClock()
    const a = await openTab()
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()
    await a.lock.setAutoLock(0)
    await settle()

    await idle(60 * 60_000)
    expect(a.lock.status.value).toBe('unlocked')
  })

  it("a busy sibling tab keeps an idle tab's clock alive", async () => {
    useIdleClock()
    const a = await openTab()
    a.lock.initAppLock()
    await settle()
    await a.lock.enable('1234')
    await settle()
    await a.lock.setAutoLock(60_000)
    await settle()

    const b = await openTab()
    b.lock.initAppLock()
    await settle()
    expect(b.lock.status.value).toBe('unlocked')

    // Tab B is where the user is. Without the activity ping, idle tab A would
    // hit its timeout and lock the session out from under them.
    for (let i = 0; i < 5; i++) {
      await idle(31_000)
      b.act()
    }
    expect(a.lock.status.value).toBe('unlocked')
    expect(b.lock.status.value).toBe('unlocked')
  })
})
