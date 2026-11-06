// The on-device copy of an installed widget: last code, state and store items, so a launch
// can show the widget straight away and keep working offline.
//
// A CACHE, NEVER A RECORD (the posterCache stance). Every row is a copy of something the
// account already has in the cloud, so losing it all costs one slower launch. Every operation
// is best-effort: a blocked database, a private window or a full disk degrades to "fetch it",
// never to an error.
//
// Rows are keyed by account, and leave with the session: on sign-out, on a remote sign-out,
// and for the previous account when a different one signs in on this host.

import { openDB, deleteDB, type IDBPDatabase } from 'idb'
import { safeLocalSet } from '~/utils/persistence/safeStorage'
import { widgetAppSplashKey } from './contract'

const DB_NAME = 'nexow-widget-apps'
const STORE = 'payloads'
const LAST_USER_KEY = 'nexow-widget-app-user'

/** The shape the page runs, kept loose here so this module has no server imports. */
export interface CachedWidgetApp {
  id: string
  versionId: string
}

export interface WidgetAppSplash {
  accent: string
  /** A small PNG data URL: painted before any bundle has run. */
  icon: string
  name: string
  /** The identity's updatedAt, so an unchanged icon isn't fetched again on every launch. */
  at?: number
}

let database: Promise<IDBPDatabase> | null = null

function db(): Promise<IDBPDatabase> {
  database ??= openDB(DB_NAME, 1, {
    upgrade(next) {
      next.createObjectStore(STORE)
    }
  })
  return database
}

function rowKey(userId: string, widgetId: string): string {
  return `${userId}:${widgetId}`
}

export async function readCachedWidgetApp<T extends CachedWidgetApp>(userId: string, widgetId: string): Promise<T | null> {
  try {
    return ((await (await db()).get(STORE, rowKey(userId, widgetId))) as T | undefined) ?? null
  } catch {
    return null
  }
}

export async function writeCachedWidgetApp(userId: string, payload: CachedWidgetApp): Promise<void> {
  try {
    // A clone, because IndexedDB refuses Vue's reactive proxies.
    await (await db()).put(STORE, JSON.parse(JSON.stringify(payload)), rowKey(userId, payload.id))
  } catch {
    /* best effort */
  }
}

export async function dropCachedWidgetApp(userId: string, widgetId: string): Promise<void> {
  try {
    await (await db()).delete(STORE, rowKey(userId, widgetId))
  } catch {
    /* best effort */
  }
}

/** Everything for every account on this host, plus what paints the first frame. */
export async function clearWidgetAppCache(): Promise<void> {
  try {
    const open = database
    database = null
    if (open) (await open).close()
    await deleteDB(DB_NAME)
  } catch {
    /* best effort */
  }
  try {
    const stale: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)
      if (key === LAST_USER_KEY || key?.startsWith('nexow-widget-app:')) stale.push(key)
    }
    for (const key of stale) localStorage.removeItem(key)
  } catch {
    /* private mode */
  }
}

/** Who last signed in on this host. Only ever an id: nothing here authorises anything. */
export function lastWidgetAppUser(): string | null {
  try {
    return localStorage.getItem(LAST_USER_KEY)
  } catch {
    return null
  }
}

/**
 * Record who is signed in, clearing the previous account's copies if it changed.
 * Awaited before a new account's data is written, so two accounts never share the store.
 */
export async function rememberWidgetAppUser(userId: string): Promise<void> {
  const previous = lastWidgetAppUser()
  if (previous && previous !== userId) await clearWidgetAppCache()
  if (previous !== userId) safeLocalSet(LAST_USER_KEY, userId)
}

export function saveWidgetAppSplash(widgetId: string, splash: WidgetAppSplash): void {
  safeLocalSet(widgetAppSplashKey(widgetId), JSON.stringify(splash))
}

export function readWidgetAppSplash(widgetId: string): WidgetAppSplash | null {
  try {
    const raw = localStorage.getItem(widgetAppSplashKey(widgetId))
    return raw ? (JSON.parse(raw) as WidgetAppSplash) : null
  } catch {
    return null
  }
}

/** Fade out the splash the inline shell script painted, once there is something under it. */
export function dismissWidgetAppSplash(): void {
  const splash = document.getElementById('nexow-widget-splash')
  if (!splash) return
  splash.style.opacity = '0'
  splash.style.pointerEvents = 'none'
  window.setTimeout(() => splash.remove(), 320)
}
