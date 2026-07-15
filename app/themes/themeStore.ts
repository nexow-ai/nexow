// Named-theme persistence: one localStorage key per theme (`nexow-appearance-theme-<id>`).
//
// Why per-key: the `nexow-appearance` prefix already classifies as the settings
// sync domain, so each theme rides sync as its own unit — per-theme 3-way merge
// in snapshot mode (mergeLocalMap) and one settings doc per theme in cloud mode
// (localMirror), with deletions tombstoning naturally via removeItem. The active
// appearance state stays in `nexow-appearance` (the boot splash reads it pre-Vue);
// this module is only the named-theme library behind it.
//
// Pure storage helpers — no Vue state — so it imports cleanly into node tests
// (the IndexedDB migration takes an injectable reader).

import { MAX_THEMES, type UserTheme } from '~/themes/contract'
import { canonicalLook } from '~/composables/settings/useAppearance'

export const THEME_KEY_PREFIX = 'nexow-appearance-theme-'
export const LEGACY_THEMES_KEY = 'nexow-appearance-themes'
const LEGACY_DB_NAME = 'nexow-themes'
const LEGACY_DB_STORE = 'themes'

export function themeStorageKey(id: string): string {
  return THEME_KEY_PREFIX + id
}

function hasStorage(): boolean {
  return typeof localStorage !== 'undefined'
}

/** Clamp an arbitrary parsed record into a well-formed UserTheme (or reject it).
 *  Synced/hand-edited/legacy data flows through here, so nothing malformed can
 *  reach the apply layer. */
function sanitizeStoredTheme(input: unknown): UserTheme | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const o = input as Record<string, unknown>
  if (typeof o.id !== 'string' || !o.id || typeof o.name !== 'string' || !o.name.trim()) return null
  return {
    id: o.id,
    name: o.name,
    description: typeof o.description === 'string' && o.description.trim() ? o.description : null,
    isShared: o.isShared === true,
    createdAt: typeof o.createdAt === 'number' ? o.createdAt : 0,
    updatedAt: typeof o.updatedAt === 'number' ? o.updatedAt : 0,
    prefs: canonicalLook(o.prefs)
  }
}

/** All stored themes, newest edit first. Malformed records are skipped. */
export function listStoredThemes(): UserTheme[] {
  if (!hasStorage()) return []
  const out: UserTheme[] = []
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    if (!key || !key.startsWith(THEME_KEY_PREFIX)) continue
    let parsed: unknown
    try { parsed = JSON.parse(localStorage.getItem(key) ?? 'null') } catch { continue }
    const theme = sanitizeStoredTheme(parsed)
    // The record's own id must match the key suffix — a hand-edited key would
    // otherwise resurrect the same theme under two ids.
    if (theme && themeStorageKey(theme.id) === key) out.push(theme)
  }
  return out.sort((a, b) => b.updatedAt - a.updatedAt)
}

export function putStoredTheme(theme: UserTheme): void {
  if (!hasStorage()) return
  try { localStorage.setItem(themeStorageKey(theme.id), JSON.stringify(theme)) } catch {}
}

export function removeStoredTheme(id: string): void {
  if (!hasStorage()) return
  try { localStorage.removeItem(themeStorageKey(id)) } catch {}
}

/** One-time: split the legacy `nexow-appearance-themes` array (SavedTheme[]) into
 *  per-theme keys. Ids are kept verbatim so `activePreset` pointers stay valid.
 *  Removing the legacy key is what makes this idempotent — and, in cloud mode,
 *  what tombstones its settings doc. Also re-run after bundle imports, which can
 *  restore the legacy key from an old backup. */
export function migrateLegacyArray(): void {
  if (!hasStorage()) return
  const raw = localStorage.getItem(LEGACY_THEMES_KEY)
  if (raw === null) return
  try {
    const arr = JSON.parse(raw)
    if (Array.isArray(arr)) {
      const existing = new Set(listStoredThemes().map(t => t.id))
      const now = Date.now()
      let dropped = 0
      arr.forEach((entry, i) => {
        if (!entry || typeof entry.id !== 'string' || typeof entry.name !== 'string') return
        if (existing.has(entry.id)) return
        if (existing.size >= MAX_THEMES) { dropped++; return }
        // Descending stamps keep the legacy array order in the updatedAt-desc list.
        const at = now - i
        putStoredTheme({
          id: entry.id,
          name: entry.name,
          description: null,
          isShared: false,
          createdAt: at,
          updatedAt: at,
          prefs: canonicalLook(entry.prefs)
        })
        existing.add(entry.id)
      })
      if (dropped) console.warn(`[nexow] theme cap (${MAX_THEMES}) reached — dropped ${dropped} legacy theme(s)`)
    }
  } catch {}
  localStorage.removeItem(LEGACY_THEMES_KEY)
}

/** Read every record out of the retired `nexow-themes` IndexedDB, then delete the
 *  database. Returns null when the DB doesn't exist — DB absence is the
 *  idempotency marker (deliberately NO flag key: a synced flag would wrongly
 *  suppress other devices' own IndexedDB migrations). */
async function readAndDeleteLegacyDb(): Promise<unknown[] | null> {
  if (typeof indexedDB === 'undefined') return null
  try {
    // Existence probe first: a plain open() CREATES the DB, which would force a
    // create+delete cycle on every boot forever.
    if (typeof indexedDB.databases === 'function') {
      const dbs = await indexedDB.databases()
      if (!dbs.some(d => d.name === LEGACY_DB_NAME)) return null
    }
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(LEGACY_DB_NAME)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    let records: unknown[] = []
    if (db.objectStoreNames.contains(LEGACY_DB_STORE)) {
      records = await new Promise<unknown[]>((resolve, reject) => {
        const req = db.transaction([LEGACY_DB_STORE], 'readonly').objectStore(LEGACY_DB_STORE).getAll()
        req.onsuccess = () => resolve(req.result as unknown[])
        req.onerror = () => reject(req.error)
      })
    }
    db.close()
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(LEGACY_DB_NAME)
      req.onsuccess = () => resolve()
      req.onerror = () => resolve()
      req.onblocked = () => resolve()
    })
    return records
  } catch {
    return null
  }
}

/** One-time: fold the retired IndexedDB themes into the per-key store — newest
 *  first when the cap forces a choice. Returns how many were added so the caller
 *  knows to rehydrate. */
export async function migrateFromIndexedDb(
  reader: () => Promise<unknown[] | null> = readAndDeleteLegacyDb
): Promise<number> {
  const records = await reader()
  if (!records?.length) return 0
  const existing = new Set(listStoredThemes().map(t => t.id))
  const candidates = records
    .map(sanitizeStoredTheme)
    .filter((t): t is UserTheme => t !== null && !existing.has(t.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  let added = 0
  for (const t of candidates) {
    if (existing.size >= MAX_THEMES) break
    putStoredTheme(t)
    existing.add(t.id)
    added++
  }
  const dropped = candidates.length - added
  if (dropped) console.warn(`[nexow] theme cap (${MAX_THEMES}) reached — dropped ${dropped} theme(s) from the retired themes DB`)
  return added
}
