// @vitest-environment node
//
// public/sw-push.js is plain JavaScript that runs inside the service worker, so it cannot
// be imported — this executes the REAL file against a fake worker global and drives its
// listeners. Two things are pinned here:
//
//   1. It loads at all. The file is bolted onto the generated sw.js with importScripts, where
//      a throw at load (a clash on the shared global scope, an ASI hazard after a statement
//      with no semicolon) kills the entire worker — push, offline and updates with it.
//   2. Tapping a notification NEVER makes the open window load a new document. That used to
//      be `client.navigate(url)` on nearly every click (a live dashboard's address bar
//      carries ?x=..&y=.., so it is never equal to the payload URL): a 25s+ cold boot just
//      to bring a window forward. Now the page is asked to open the target in place, and
//      only a page that never answers (an older build in a tab left open across a deploy)
//      gets the legacy navigation.

import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const SCOPE = 'https://x.nexow.ai/'
const SOURCE = readFileSync(new URL('../../public/sw-push.js', import.meta.url), 'utf8')

type Listener = (event: unknown) => void

interface FakeClient {
  url: string
  focus: ReturnType<typeof vi.fn>
  navigate: ReturnType<typeof vi.fn>
  postMessage: ReturnType<typeof vi.fn>
}

/** A window client. `answers`: does the page reply on the port it was handed? */
function windowClient(url: string, answers: boolean): FakeClient {
  const client: FakeClient = {
    url,
    focus: vi.fn(async () => client),
    navigate: vi.fn(async () => client),
    postMessage: vi.fn((_message: unknown, transfer?: MessagePort[]) => {
      if (answers) transfer?.[0]?.postMessage({ handled: true })
    })
  }
  return client
}

function loadWorker(clients: FakeClient[]) {
  const listeners: Record<string, Listener> = {}
  const self = {
    addEventListener: (type: string, fn: Listener) => { listeners[type] = fn },
    registration: { scope: SCOPE, showNotification: vi.fn(), pushManager: {} },
    clients: {
      matchAll: vi.fn(async () => clients),
      openWindow: vi.fn(async () => null)
    }
  }
  runInNewContext(SOURCE, { self, URL, MessageChannel, setTimeout, clearTimeout, console, fetch: vi.fn() })
  return { listeners, self }
}

/** Fire notificationclick and wait for the handler's waitUntil promise. */
async function click(worker: ReturnType<typeof loadWorker>, url: string | undefined) {
  let pending: Promise<unknown> = Promise.resolve()
  worker.listeners.notificationclick!({
    notification: { close: vi.fn(), data: url === undefined ? undefined : { url } },
    waitUntil: (p: Promise<unknown>) => { pending = p }
  })
  await pending
}

describe('public/sw-push.js', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('loads and registers every listener (a throw here takes the whole worker down)', () => {
    const { listeners } = loadWorker([])
    expect(Object.keys(listeners).sort()).toEqual(['notificationclick', 'push', 'pushsubscriptionchange'])
  })

  it('asks the open dashboard to open the target in place — no navigation, no new window', async () => {
    const dash = windowClient(`${SCOPE}?x=1&y=3`, true)
    const worker = loadWorker([dash])

    await click(worker, '/?panel=bots')

    expect(dash.focus).toHaveBeenCalledTimes(1)
    expect(dash.postMessage).toHaveBeenCalledTimes(1)
    expect(dash.postMessage.mock.calls[0]![0]).toEqual({ type: 'nexow:open', url: `${SCOPE}?panel=bots` })
    // A reply port must travel with it, or the worker could never learn it was handled.
    expect(dash.postMessage.mock.calls[0]![1]).toHaveLength(1)
    expect(dash.navigate).not.toHaveBeenCalled()
    expect(worker.self.clients.openWindow).not.toHaveBeenCalled()
  })

  it('does not reload the window for the default "/" payload either (local DM / community alerts)', async () => {
    const dash = windowClient(`${SCOPE}?x=1&y=3&messages`, true)
    const worker = loadWorker([dash])

    await click(worker, undefined)

    expect(dash.navigate).not.toHaveBeenCalled()
    expect(dash.postMessage.mock.calls[0]![0]).toEqual({ type: 'nexow:open', url: SCOPE })
  })

  it('falls back to the legacy navigation only when the page never answers (an older build)', async () => {
    const stale = windowClient(`${SCOPE}?x=1&y=3`, false)
    const worker = loadWorker([stale])

    const clicked = click(worker, '/?panel=bots')
    await vi.advanceTimersByTimeAsync(3000)
    await clicked

    expect(stale.postMessage).toHaveBeenCalledTimes(1)
    expect(stale.navigate).toHaveBeenCalledWith(`${SCOPE}?panel=bots`)
    expect(worker.self.clients.openWindow).not.toHaveBeenCalled()
  })

  it('does not navigate a stale page that is already on the target', async () => {
    const stale = windowClient(`${SCOPE}?panel=bots`, false)
    const worker = loadWorker([stale])

    const clicked = click(worker, '/?panel=bots')
    await vi.advanceTimersByTimeAsync(3000)
    await clicked

    expect(stale.navigate).not.toHaveBeenCalled()
  })

  it('opens a window only when none exists', async () => {
    const worker = loadWorker([])
    await click(worker, '/?panel=bots')
    expect(worker.self.clients.openWindow).toHaveBeenCalledWith(`${SCOPE}?panel=bots`)
  })

  it('ignores windows of other origins', async () => {
    const foreign = windowClient('https://evil.example/', true)
    const worker = loadWorker([foreign])

    await click(worker, '/?panel=bots')

    expect(foreign.focus).not.toHaveBeenCalled()
    expect(foreign.postMessage).not.toHaveBeenCalled()
    expect(worker.self.clients.openWindow).toHaveBeenCalledTimes(1)
  })

  it('prefers the dashboard over a more recently focused public page', async () => {
    const profile = windowClient(`${SCOPE}someone`, true)
    const dash = windowClient(`${SCOPE}?x=1&y=1`, true)
    const worker = loadWorker([profile, dash])

    await click(worker, '/?panel=bots')

    expect(dash.postMessage).toHaveBeenCalledTimes(1)
    expect(profile.postMessage).not.toHaveBeenCalled()
  })

  it('survives a client that cannot be focused or messaged', async () => {
    const broken = windowClient(`${SCOPE}?x=1&y=1`, false)
    broken.focus.mockRejectedValue(new Error('detached'))
    broken.postMessage.mockImplementation(() => { throw new Error('closed') })
    const worker = loadWorker([broken])

    await expect(click(worker, '/?panel=bots')).resolves.toBeUndefined()
    expect(broken.navigate).toHaveBeenCalledWith(`${SCOPE}?panel=bots`)
  })
})
