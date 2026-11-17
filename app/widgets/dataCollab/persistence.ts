import { uid } from '~/sync/session'

type Flush = () => Promise<unknown> | undefined
const frames = new Map<string, Set<Flush>>()
const MOVING_PREFIX = 'nexow-sync-widget-move:'
const MOVE_LEASE_MS = 120_000
const moving = new Map<string, string>()
interface AcceptanceLease { id: string; expiresAt: number }
function readAcceptanceLease(ownerId: string): AcceptanceLease | null {
  if (typeof localStorage === 'undefined') return null
  const raw = localStorage.getItem(MOVING_PREFIX + ownerId)
  if (!raw) return null
  const value = JSON.parse(raw) as AcceptanceLease
  if (!value || typeof value.id !== 'string' || !Number.isFinite(value.expiresAt)) throw new Error('The widget storage move status could not be read safely. Reload to retry.')
  return value
}

/** A live move must keep its cross-tab acceptance flag through the source wipe.
 * Expired or malformed flags are ordinary stale device bookkeeping. */
export function isActiveWidgetDataMoveStorageKey(key: string): boolean {
  if (!key.startsWith(MOVING_PREFIX)) return false
  try { return (readAcceptanceLease(key.slice(MOVING_PREFIX.length))?.expiresAt ?? 0) > Date.now() }
  catch { return false }
}

/** New SDK requests stop while accepted writes drain into a storage move.
 * The owner-scoped flag also reaches other tabs; foreign accounts stay usable. */
export function assertWidgetDataAcceptance(ownerId: string | null = uid()): void {
  if (!ownerId) return
  if (moving.has(ownerId) || (readAcceptanceLease(ownerId)?.expiresAt ?? 0) > Date.now()) {
    throw new Error('Widget storage is moving. Wait for it to finish before editing.')
  }
}

export function freezeWidgetDataAcceptance(ownerId: string) {
  assertWidgetDataAcceptance(ownerId)
  const id = crypto.randomUUID()
  let released = false
  let published = false
  const write = () => {
    if (typeof localStorage === 'undefined') throw new Error('Device storage is unavailable. Your widget storage was not moved.')
    const lease = { id, expiresAt: Date.now() + MOVE_LEASE_MS }
    const encoded = JSON.stringify(lease)
    localStorage.setItem(MOVING_PREFIX + ownerId, encoded)
    if (localStorage.getItem(MOVING_PREFIX + ownerId) !== encoded) throw new Error('The widget storage move could not be protected. Nothing was moved.')
  }
  moving.set(ownerId, id)
  return {
    // Publish only after the atomic IndexedDB owner lease was acquired. Two
    // windows racing a move must not replace or remove the winner's flag.
    publish() {
      const current = readAcceptanceLease(ownerId)
      if (current && current.expiresAt > Date.now() && current.id !== id) throw new Error('Widget storage is already moving in another window.')
      write()
      published = true
    },
    assertHeld() {
      if (released) throw new Error('The widget storage move protection was released.')
      if (published) {
        const current = readAcceptanceLease(ownerId)
        if (current?.id !== id || current.expiresAt <= Date.now()) throw new Error('The widget storage move protection expired or changed. Please retry.')
      }
    },
    renew() {
      if (released || !published || readAcceptanceLease(ownerId)?.id !== id) throw new Error('The widget storage move lease changed. Nothing else was moved.')
      write()
    },
    release() {
      if (released) return
      released = true
      if (moving.get(ownerId) === id) moving.delete(ownerId)
      if (published && readAcceptanceLease(ownerId)?.id === id) localStorage.removeItem(MOVING_PREFIX + ownerId)
    }
  }
}

/** Several live surfaces may show one source widget. Drain every mounted frame
 * before ending its session, so the final snapshot includes debounced edits. */
export function registerWidgetDataFlush(id: string, flush: Flush) {
  const entries = frames.get(id) ?? new Set<Flush>()
  entries.add(flush); frames.set(id, entries)
  return () => { entries.delete(flush); if (!entries.size) frames.delete(id) }
}
export async function drainWidgetData(id: string) {
  await Promise.all([...(frames.get(id) ?? [])].map(flush => flush()))
}

export async function drainAllWidgetData() {
  await Promise.all([...frames.values()].flatMap(entries => [...entries]).map(flush => flush()))
}
