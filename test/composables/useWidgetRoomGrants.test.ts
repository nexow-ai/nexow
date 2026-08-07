// useWidgetRoomGrants — the viewer's one-time consents for what a PUBLIC widget
// may do on their behalf (join its live room, reveal the wallet address), a
// per-device localStorage map in the useWidgetChatPrefs shape.
//
// What this protects:
//
//   * Consent is OPT-IN: an unknown widget holds no grants, and hydration only
//     trusts a literal `true` — a doctored blob ({"room": "yes"}) must not smuggle
//     a grant in as truthy.
//   * Grants are scoped to ONE widget instance: granting on one canvas box never
//     bleeds into another (a fresh install must re-ask).
//   * Grants are scoped to ONE ACCOUNT: the app switches accounts without a
//     reload, and a consent belongs to a person, not to a browser profile — so
//     entries are keyed `<userId>:<widgetId>` and the next person signed in on a
//     shared machine is asked again rather than silently presence-tracked into a
//     public roster under someone else's grant.
//   * grant() flips exactly the named key; revoke() withdraws EVERYTHING for the
//     widget — both round-trip through localStorage so consent survives a reload.
//   * A malformed blob degrades to "no grants" instead of throwing: the
//     conservative failure mode for a consent store.
//
// The composable holds module-level singleton state, so each test starts fresh
// via vi.resetModules(). The useState map outlives resetModules whenever
// localStorage is empty (hydration only overwrites it when there's a saved blob),
// so every test uses its OWN widget ids.

import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ref } from 'vue'

const STORAGE_KEY = 'nexow-widget-room-grants'

// The signed-in account the composable scopes entries to; tests move it to
// exercise the account boundary.
const { authState } = vi.hoisted(() => ({ authState: { userId: null as string | null } }))
vi.mock('~/composables/account/useAuth', () => ({
  useAuth: () => ({ userId: ref(authState.userId) })
}))

/** The storage key an entry lands under for the current account. */
const scoped = (widgetId: string) => `${authState.userId ?? 'anon'}:${widgetId}`

async function freshGrants() {
  vi.resetModules()
  const { useWidgetRoomGrants } = await import('~/composables/widgets/useWidgetRoomGrants')
  return useWidgetRoomGrants()
}

function saved(entries: Record<string, unknown>) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(entries))
}

async function written(): Promise<Record<string, { room?: unknown; walletAddress?: unknown }>> {
  // The persist watcher flushes post-tick; let it run before reading back.
  await new Promise((r) => setTimeout(r))
  return JSON.parse(localStorage.getItem(STORAGE_KEY)!)
}

beforeEach(() => {
  localStorage.clear()
  authState.userId = 'user-a'
})

describe('useWidgetRoomGrants', () => {
  it('holds no grants for a widget it has never seen', async () => {
    const { has, grants } = await freshGrants()
    expect(has('unknown-w', 'room')).toBe(false)
    expect(has('unknown-w', 'walletAddress')).toBe(false)
    expect(grants('unknown-w').value).toEqual({ room: false, walletAddress: false })
  })

  it('grant() flips exactly the named key and persists it', async () => {
    const { has, grant } = await freshGrants()
    grant('grant-w', 'room')

    expect(has('grant-w', 'room')).toBe(true)
    // The other consent stays withheld — one grant never implies the other.
    expect(has('grant-w', 'walletAddress')).toBe(false)

    const blob = await written()
    expect(blob[scoped('grant-w')]).toEqual({ room: true, walletAddress: false })
  })

  // A shared machine: whoever signs in next must be asked again, not silently
  // admitted to a live room under the previous person's consent.
  it('never lends one account\'s consent to the next person signed in', async () => {
    const { has, grant } = await freshGrants()
    grant('shared-w', 'room')
    expect(has('shared-w', 'room')).toBe(true)

    authState.userId = 'user-b'
    const second = await freshGrants()
    expect(second.has('shared-w', 'room')).toBe(false)

    // …and granting as B leaves A's own consent intact.
    second.grant('shared-w', 'room')
    const blob = await written()
    expect(blob['user-a:shared-w']).toEqual({ room: true, walletAddress: false })
    expect(blob['user-b:shared-w']).toEqual({ room: true, walletAddress: false })
  })

  it('stacks both grants on the same widget without clobbering', async () => {
    const { has, grant } = await freshGrants()
    grant('stack-w', 'room')
    grant('stack-w', 'walletAddress')
    expect(has('stack-w', 'room')).toBe(true)
    expect(has('stack-w', 'walletAddress')).toBe(true)
  })

  it('scopes consent per widget id — no cross-widget leakage', async () => {
    const { has, grant } = await freshGrants()
    grant('leak-a', 'room')
    expect(has('leak-a', 'room')).toBe(true)
    expect(has('leak-b', 'room')).toBe(false)
    expect(has('leak-b', 'walletAddress')).toBe(false)
  })

  it('revoke() withdraws every grant for the widget and persists the removal', async () => {
    const { has, grant, revoke } = await freshGrants()
    grant('revoke-w', 'room')
    grant('revoke-w', 'walletAddress')

    revoke('revoke-w')

    expect(has('revoke-w', 'room')).toBe(false)
    expect(has('revoke-w', 'walletAddress')).toBe(false)
    // The whole entry is gone from storage, not zeroed in place.
    const blob = await written()
    expect(blob[scoped('revoke-w')]).toBeUndefined()
  })

  it('degrades a malformed blob to defaults instead of throwing', async () => {
    localStorage.setItem(STORAGE_KEY, '{not json')
    const { has } = await freshGrants()
    expect(has('malformed-w', 'room')).toBe(false)
    expect(has('malformed-w', 'walletAddress')).toBe(false)
  })

  it('hydration only trusts a literal true — truthy strings stay withheld', async () => {
    saved({
      [scoped('hydrate-w')]: { room: 'yes', walletAddress: 1 },
      [scoped('hydrate-ok')]: { room: true },
      [scoped('hydrate-junk')]: 'granted'
    })

    const { has } = await freshGrants()
    expect(has('hydrate-w', 'room')).toBe(false)
    expect(has('hydrate-w', 'walletAddress')).toBe(false)
    // A real true survives the round-trip, missing keys default off.
    expect(has('hydrate-ok', 'room')).toBe(true)
    expect(has('hydrate-ok', 'walletAddress')).toBe(false)
    // An entry that isn't even an object collapses to defaults.
    expect(has('hydrate-junk', 'room')).toBe(false)
  })

  it('grants() is live — the badge popover sees a grant the moment it lands', async () => {
    const { grant, grants } = await freshGrants()
    const view = grants('live-w')
    expect(view.value.room).toBe(false)

    grant('live-w', 'room')
    expect(view.value).toEqual({ room: true, walletAddress: false })
  })
})
