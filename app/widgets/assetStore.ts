// Where a widget file's BYTES live, and how to get them back.
//
// The tree holds a pointer (~/widgets/assets); this module holds the bytes it names:
//
//   cloud account   →  private bucket `widget-files`, at `<owner>/<sha256>.<ext>` (0196).
//                      The owner reads through a short-lived signed URL; nobody else can.
//   privacy mode    →  IndexedDB `nexow-widget-files`, on this device only. Never uploaded:
//                      that is the whole promise of the mode (see ~/sync/privacyMode).
//   anyone else     →  the PUBLIC copy at `profile-posts/<owner>/widget-files/<sha>.<ext>`,
//                      which exists only once the widget's code was made public (a release,
//                      a community share, an open-source repo). A 404 there means the file
//                      is private — the viewers show a "Private file" card.
//
// Content-addressed: an object is named by its own hash, so it never changes, a second
// upload of the same bytes is a no-op (409), and a version saved last month still opens the
// bytes it was saved with.
//
// Same split as the camera roll (~/capture/cameraRoll + cameraRollCloud): a private
// owner-foldered bucket for the account copy, an `idb` database for the device copy.

import { openDB, type IDBPDatabase } from 'idb'
import { isCloudMode } from '~/sync/mode'
import { liveUid, syncClient, uid } from '~/sync/session'
import {
  ASSET_TYPES,
  MAX_ASSET_BYTES,
  WIDGET_FILES_DB_NAME,
  assetExtOf,
  assetObjectPath,
  assetPublicObjectPath,
  formatAssetSize,
  makeAssetPointer,
  posterObjectPath,
  type AssetPointer
} from '~/widgets/assets'

export const WIDGET_FILES_BUCKET = 'widget-files'
/** Where the public copy of a published widget's file lives (owner-foldered, public read). */
export const WIDGET_FILES_PUBLIC_BUCKET = 'profile-posts'
export { WIDGET_FILES_DB_NAME }
const DB_VERSION = 1
const STORE = 'blobs'
const SIGNED_URL_SECONDS = 60 * 60
/** Re-sign this long before a URL expires, so a URL handed out is good for a while. */
const SIGNED_URL_SLACK_MS = 5 * 60 * 1000
/** Bytes kept in memory across views (a PDF opened twice is fetched once). */
const BYTES_CACHE_BUDGET = 150 * 1024 * 1024

export type AssetStoreErrorCode =
  | 'unsupported'
  | 'too-large'
  | 'signed-out'
  | 'bucket-missing'
  | 'upload-failed'
  | 'not-found'
  | 'private'

/** A failure the UI can name. `message` is user-facing English; components map `code` to i18n. */
export class AssetStoreError extends Error {
  readonly code: AssetStoreErrorCode
  constructor(code: AssetStoreErrorCode, message: string) {
    super(message)
    this.name = 'AssetStoreError'
    this.code = code
  }
}

// ───────────────────────────── hashing ─────────────────────────────

/** Lowercase hex SHA-256. */
export async function sha256Hex(data: ArrayBuffer | Blob): Promise<string> {
  const buf = data instanceof Blob ? await data.arrayBuffer() : data
  const digest = await crypto.subtle.digest('SHA-256', buf)
  const bytes = new Uint8Array(digest)
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

// ───────────────────────────── device copy ─────────────────────────────

interface StoredBlob {
  sha256: string
  mime: string
  /** Bytes, not a Blob: Blobs don't survive every structured-clone implementation the same
   *  way (same choice as the camera roll). */
  data: ArrayBuffer
  bytes: number
  savedAt: number
}

let dbPromise: Promise<IDBPDatabase> | null = null
function localDb(): Promise<IDBPDatabase> {
  if (!dbPromise) {
    dbPromise = openDB(WIDGET_FILES_DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'sha256' })
      }
    }).catch((err) => {
      dbPromise = null
      throw err
    })
  }
  return dbPromise
}

async function readLocal(sha256: string): Promise<StoredBlob | null> {
  if (typeof indexedDB === 'undefined') return null
  try {
    return ((await (await localDb()).get(STORE, sha256)) as StoredBlob | undefined) ?? null
  } catch {
    return null
  }
}

async function writeLocal(sha256: string, mime: string, data: ArrayBuffer): Promise<void> {
  const db = await localDb()
  const row: StoredBlob = { sha256, mime, data, bytes: data.byteLength, savedAt: Date.now() }
  await db.put(STORE, row)
}

/** Every blob on this device (privacy-mode deactivation uploads them). */
export async function listLocalAssets(): Promise<Array<{ sha256: string; mime: string; bytes: number }>> {
  if (typeof indexedDB === 'undefined') return []
  const rows = (await (await localDb()).getAll(STORE)) as StoredBlob[]
  return rows.map((r) => ({ sha256: r.sha256, mime: r.mime, bytes: r.bytes }))
}

/** One device blob's bytes, or null. */
export async function readLocalAsset(sha256: string): Promise<ArrayBuffer | null> {
  return (await readLocal(sha256))?.data ?? null
}

/** Put bytes on this device under their hash (privacy-mode activation copies them here). */
export async function writeLocalAsset(sha256: string, mime: string, data: ArrayBuffer): Promise<void> {
  await writeLocal(sha256, mime, data)
}

// ───────────────────────────── memory cache ─────────────────────────────

const bytesCache = new Map<string, ArrayBuffer>()
let cachedBytes = 0

function cacheBytes(sha256: string, data: ArrayBuffer): void {
  if (data.byteLength > BYTES_CACHE_BUDGET / 2) return
  const prev = bytesCache.get(sha256)
  if (prev) {
    bytesCache.delete(sha256)
    cachedBytes -= prev.byteLength
  }
  bytesCache.set(sha256, data)
  cachedBytes += data.byteLength
  for (const [key, value] of bytesCache) {
    if (cachedBytes <= BYTES_CACHE_BUDGET) break
    bytesCache.delete(key)
    cachedBytes -= value.byteLength
  }
}

function cachedCopy(sha256: string): ArrayBuffer | null {
  const hit = bytesCache.get(sha256)
  if (!hit) return null
  // LRU touch.
  bytesCache.delete(sha256)
  bytesCache.set(sha256, hit)
  // A COPY: callers may transfer the buffer to a sandbox frame, which detaches it.
  return hit.slice(0)
}

// ───────────────────────────── upload ─────────────────────────────

function isDuplicate(error: { message?: string; statusCode?: string | number } | null): boolean {
  if (!error) return false
  const msg = (error.message ?? '').toLowerCase()
  return String(error.statusCode ?? '') === '409' || msg.includes('already exists') || msg.includes('duplicate')
}

function isBucketMissing(error: { message?: string } | null): boolean {
  return !!error && /bucket not found/i.test(error.message ?? '')
}

async function uploadBytes(path: string, data: ArrayBuffer, mime: string): Promise<void> {
  const client = syncClient()
  if (!client) throw new AssetStoreError('signed-out', 'Sign in to add files to a widget.')
  const { error } = await client.storage
    .from(WIDGET_FILES_BUCKET)
    .upload(path, new Blob([data], { type: mime }), {
      contentType: mime,
      upsert: false,
      // Named by its own hash: the bytes at this path can never change.
      cacheControl: '31536000'
    })
  if (!error || isDuplicate(error)) return
  if (isBucketMissing(error)) {
    throw new AssetStoreError('bucket-missing', 'File storage is not available yet — try again after the next update.')
  }
  throw new AssetStoreError('upload-failed', `The file could not be uploaded: ${error.message}`)
}

/**
 * Store a file's bytes and return the pointer that names them.
 *
 * Throws AssetStoreError: 'unsupported' (a format a widget can't hold), 'too-large',
 * 'signed-out' (cloud mode without a live session), 'bucket-missing' (0196 not applied —
 * deploys ship before migrations), 'upload-failed'.
 */
export async function putAsset(
  file: Blob,
  opts: { name: string; ext?: string; poster?: string; meta?: Record<string, unknown> }
): Promise<AssetPointer> {
  const ext = (opts.ext ?? assetExtOf({ name: opts.name, type: file.type }))?.toLowerCase() ?? null
  const type = ext ? ASSET_TYPES[ext] : undefined
  if (!ext || !type) {
    throw new AssetStoreError('unsupported', `A widget can't hold ${opts.name}. It holds images, video, audio, PDF, Word, Excel, PowerPoint and text files.`)
  }
  if (file.size > MAX_ASSET_BYTES) {
    throw new AssetStoreError('too-large', `${opts.name} is ${formatAssetSize(file.size)} — the limit is ${formatAssetSize(MAX_ASSET_BYTES)} per file.`)
  }
  const data = await file.arrayBuffer()
  const sha256 = await sha256Hex(data)

  let owner = ''
  if (!isCloudMode()) {
    // Privacy mode: the device is the only copy. Stamp the account (when there is one) so
    // the bytes land in the right folder if the mode is ever turned off.
    await writeLocal(sha256, type.mime, data)
    owner = uid() ?? ''
  } else {
    const me = await liveUid()
    if (!me) throw new AssetStoreError('signed-out', 'Sign in to add files to a widget.')
    await uploadBytes(`${me}/${sha256}.${ext}`, data, type.mime)
    owner = me
  }
  cacheBytes(sha256, data)
  return makeAssetPointer({ name: opts.name, ext, size: data.byteLength, sha256, owner, poster: opts.poster, meta: opts.meta })
}

/** Store a video's poster frame (a JPEG) beside it and return its hash. */
export async function putPoster(jpeg: Blob): Promise<string> {
  const data = await jpeg.arrayBuffer()
  const sha256 = await sha256Hex(data)
  if (!isCloudMode()) {
    await writeLocal(sha256, 'image/jpeg', data)
  } else {
    const me = await liveUid()
    if (!me) throw new AssetStoreError('signed-out', 'Sign in to add files to a widget.')
    await uploadBytes(`${me}/${sha256}.jpg`, data, 'image/jpeg')
  }
  return sha256
}

// ───────────────────────────── reading ─────────────────────────────

/** Where to read a pointer's bytes from, decided once per call. */
type Source = { kind: 'local' } | { kind: 'signed'; path: string } | { kind: 'public'; path: string } | { kind: 'none' }

async function sourceOf(owner: string, objectPath: string, publicPath: string | null): Promise<Source> {
  if (!isCloudMode()) {
    // Privacy mode reads its own files from the device. Someone ELSE's file (an installed
    // published widget) is public content — loading it the way an image loads is fine.
    if (!owner || owner === uid()) return { kind: 'local' }
    return publicPath ? { kind: 'public', path: publicPath } : { kind: 'none' }
  }
  if (owner && owner === uid()) return { kind: 'signed', path: objectPath }
  return publicPath ? { kind: 'public', path: publicPath } : { kind: 'none' }
}

// Signed URLs: cached per path until close to expiry, and minted in BATCHES — a screen of
// File widgets booting together would otherwise make one request each.
const signedCache = new Map<string, { url: string; expiresAt: number }>()
let pendingSign: Map<string, Array<(url: string | null) => void>> | null = null

function flushSign(): void {
  const batch = pendingSign
  pendingSign = null
  if (!batch?.size) return
  const client = syncClient()
  const paths = [...batch.keys()]
  const settle = (map: Map<string, string>) => {
    for (const [path, waiters] of batch) {
      const url = map.get(path) ?? null
      if (url) signedCache.set(path, { url, expiresAt: Date.now() + SIGNED_URL_SECONDS * 1000 })
      for (const w of waiters) w(url)
    }
  }
  if (!client) {
    settle(new Map())
    return
  }
  void client.storage
    .from(WIDGET_FILES_BUCKET)
    .createSignedUrls(paths, SIGNED_URL_SECONDS)
    .then(({ data }) => {
      settle(new Map((data ?? []).flatMap((e) => (e.path && e.signedUrl ? [[e.path, e.signedUrl] as const] : []))))
    })
    .catch(() => settle(new Map()))
}

function signedUrl(path: string): Promise<string | null> {
  const hit = signedCache.get(path)
  if (hit && hit.expiresAt - Date.now() > SIGNED_URL_SLACK_MS) return Promise.resolve(hit.url)
  return new Promise((resolve) => {
    if (!pendingSign) {
      pendingSign = new Map()
      setTimeout(flushSign, 0)
    }
    const waiters = pendingSign.get(path) ?? []
    waiters.push(resolve)
    pendingSign.set(path, waiters)
  })
}

function publicUrl(path: string): string | null {
  const client = syncClient()
  if (!client) return null
  try {
    return client.storage.from(WIDGET_FILES_PUBLIC_BUCKET).getPublicUrl(path).data.publicUrl || null
  } catch {
    return null
  }
}

// Device blobs become object URLs once per hash for the session (they back <img>/<video>
// elements in the HOST page; a sandbox frame can't load them — its origin is opaque, so it
// is handed bytes instead).
const localUrls = new Map<string, string>()

async function localUrl(sha256: string): Promise<string | null> {
  const known = localUrls.get(sha256)
  if (known) return known
  const row = await readLocal(sha256)
  if (!row) return null
  const url = URL.createObjectURL(new Blob([row.data], { type: row.mime }))
  localUrls.set(sha256, url)
  return url
}

async function urlFor(owner: string, sha256: string, objectPath: string, publicPath: string | null): Promise<string | null> {
  const src = await sourceOf(owner, objectPath, publicPath)
  switch (src.kind) {
    case 'local': return localUrl(sha256)
    case 'signed': return signedUrl(src.path)
    case 'public': return publicUrl(src.path)
    default: return null
  }
}

/**
 * A URL the HOST page can load the file from (an <img>, a <video>, a fetch), or null when
 * this viewer can't read it (someone else's private file). In privacy mode it is a `blob:`
 * URL, which a sandbox frame cannot load — hand the frame bytes (assetBytes) instead.
 */
export function assetUrl(p: AssetPointer): Promise<string | null> {
  return urlFor(p.owner, p.sha256, assetObjectPath(p), assetPublicObjectPath(p))
}

/** Is this URL loadable from inside a sandbox frame? (Signed and public storage URLs are;
 *  the sandbox CSP allows the Supabase origin on img-src/media-src. Object URLs are not.) */
export function isFrameLoadableUrl(url: string): boolean {
  return /^https:\/\//.test(url)
}

/** A video's poster URL, or null. */
export function posterUrl(p: AssetPointer): Promise<string | null> {
  const path = posterObjectPath(p)
  if (!path || !p.poster) return Promise.resolve(null)
  return urlFor(p.owner, p.poster, path, `${p.owner}/widget-files/${p.poster}.jpg`)
}

/**
 * The file's bytes (a fresh copy — safe to transfer to a frame). Throws AssetStoreError
 * 'private' when this viewer may not read it, 'not-found' when the bytes are gone.
 */
export async function assetBytes(p: AssetPointer): Promise<ArrayBuffer> {
  const hit = cachedCopy(p.sha256)
  if (hit) return hit
  const src = await sourceOf(p.owner, assetObjectPath(p), assetPublicObjectPath(p))
  if (src.kind === 'local') {
    const row = await readLocal(p.sha256)
    if (!row) throw new AssetStoreError('not-found', `${p.name} is not on this device.`)
    cacheBytes(p.sha256, row.data)
    return row.data.slice(0)
  }
  const url = await assetUrl(p)
  if (!url) throw new AssetStoreError('private', `${p.name} is private to its owner.`)
  const res = await fetch(url)
  if (!res.ok) {
    throw res.status === 400 || res.status === 404
      ? new AssetStoreError(src.kind === 'public' ? 'private' : 'not-found', src.kind === 'public' ? `${p.name} is private to its owner.` : `${p.name} could not be found.`)
      : new AssetStoreError('not-found', `${p.name} could not be loaded (${res.status}).`)
  }
  const data = await res.arrayBuffer()
  cacheBytes(p.sha256, data)
  return data.slice(0)
}

/** The bytes as a Blob with the right type (what the editors and Download want). */
export async function assetBlob(p: AssetPointer): Promise<Blob> {
  return new Blob([await assetBytes(p)], { type: p.mime })
}

// ───────────────────────────── publishing ─────────────────────────────

/** Copies this session already made (or found), so republishing doesn't re-upload. */
const published = new Set<string>()

async function copyPublic(me: string, sha256: string, ext: string, mime: string, read: () => Promise<ArrayBuffer>): Promise<boolean> {
  const client = syncClient()
  if (!client) return false
  const path = `${me}/widget-files/${sha256}.${ext}`
  if (published.has(path)) return true
  const { error } = await client.storage
    .from(WIDGET_FILES_PUBLIC_BUCKET)
    .upload(path, new Blob([await read()], { type: mime }), { contentType: mime, upsert: false, cacheControl: '31536000' })
  if (error && !isDuplicate(error)) return false
  published.add(path)
  return true
}

/**
 * Make the PUBLIC copy of each of these files the signed-in user owns, so that whoever
 * receives the widget's code — a buyer, a follower, a forker — can open its files too
 * (assetUrl derives the public path for any non-owner). Called at exactly the points where
 * the CODE becomes public: a marketplace release, a community post, an open-source repo
 * push. Never in privacy mode, never for someone else's file, and best-effort: a copy that
 * fails leaves that file showing as private, which is where it started. Resolves how many
 * copies exist afterwards.
 */
export async function publishAssetCopies(pointers: readonly AssetPointer[]): Promise<number> {
  if (!pointers.length || !isCloudMode()) return 0
  const me = await liveUid()
  if (!me) return 0
  let done = 0
  for (const p of pointers) {
    if (p.owner !== me) continue
    try {
      if (await copyPublic(me, p.sha256, p.ext, p.mime, () => assetBytes(p))) done++
      if (p.poster) {
        const posterPath = posterObjectPath(p)
        if (posterPath) {
          await copyPublic(me, p.poster, 'jpg', 'image/jpeg', async () => {
            const url = await signedUrl(posterPath)
            if (!url) throw new Error('poster unavailable')
            return (await fetch(url)).arrayBuffer()
          })
        }
      }
    } catch (err) {
      console.warn('[nexow] widget file not published', p.name, err)
    }
  }
  return done
}

// ───────────────────────────── privacy-mode moves ─────────────────────────────
// Privacy mode keeps the widget files on the device; the cloud copy must move with the
// rest of the account, in both directions, and a failure must ABORT the move (the caller
// throws) rather than leave a widget pointing at bytes that exist nowhere.

const MIME_BY_EXT: Record<string, string> = Object.fromEntries([
  ...Object.entries(ASSET_TYPES).map(([ext, t]) => [ext, t.mime] as const),
  ['jpg', 'image/jpeg'] as const
])

/** Every object in this account's `widget-files` folder. */
async function listCloudFiles(userId: string): Promise<string[]> {
  const client = syncClient()
  if (!client) throw new Error('Not connected')
  const names: string[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await client.storage.from(WIDGET_FILES_BUCKET).list(userId, { limit: 1000, offset })
    if (error) {
      // The bucket not existing yet (0196 unapplied) means there is nothing to move.
      if (isBucketMissing(error)) return []
      throw new Error(error.message)
    }
    for (const o of data ?? []) if (o.name && /^[0-9a-f]{64}\.[a-z0-9]+$/.test(o.name)) names.push(o.name)
    if (!data || data.length < 1000) return names
  }
}

/** Activation (cloud → device): copy every widget file onto this device. Throws on any
 *  failure — the caller aborts the move with the cloud copy intact. */
export async function copyCloudFilesToDevice(userId: string): Promise<number> {
  const client = syncClient()
  if (!client) throw new Error('Not connected')
  let n = 0
  for (const name of await listCloudFiles(userId)) {
    const sha = name.slice(0, 64)
    if (await readLocal(sha)) continue
    const { data, error } = await client.storage.from(WIDGET_FILES_BUCKET).download(`${userId}/${name}`)
    if (error || !data) throw new Error(`Could not copy a widget file to this device (${name})`)
    await writeLocal(sha, MIME_BY_EXT[name.split('.').pop() ?? ''] ?? data.type ?? 'application/octet-stream', await data.arrayBuffer())
    n++
  }
  return n
}

/** After activation's cloud wipe: remove the account's cloud copy of the files.
 *  Best-effort, like the legacy `sync` bucket cleanup beside it. */
export async function removeCloudFiles(userId: string): Promise<void> {
  const client = syncClient()
  if (!client) return
  try {
    const names = await listCloudFiles(userId)
    for (let i = 0; i < names.length; i += 100) {
      await client.storage.from(WIDGET_FILES_BUCKET).remove(names.slice(i, i + 100).map((n) => `${userId}/${n}`))
    }
  } catch {
    /* best-effort */
  }
}

/** Deactivation (device → cloud): upload every device file to the account. Throws on any
 *  failure — the caller aborts with the device copy untouched. The stored extension is
 *  not kept on the device, so each blob goes up under every name a pointer may use for it
 *  (`<sha>.<ext>` from its MIME type, plus `<sha>.jpg` for posters). */
export async function uploadDeviceFilesToCloud(userId: string): Promise<number> {
  const rows = await listLocalAssets()
  let n = 0
  for (const row of rows) {
    const data = await readLocalAsset(row.sha256)
    if (!data) continue
    const exts = Object.entries(ASSET_TYPES).filter(([, t]) => t.mime === row.mime).map(([ext]) => ext)
    if (row.mime === 'image/jpeg' && !exts.includes('jpg')) exts.push('jpg')
    for (const ext of exts.length ? exts : ['bin']) {
      await uploadBytes(`${userId}/${row.sha256}.${ext}`, data, row.mime)
    }
    n++
  }
  return n
}

/** Test seam: forget every cache. */
export function resetAssetStoreCaches(): void {
  bytesCache.clear()
  cachedBytes = 0
  signedCache.clear()
  pendingSign = null
  published.clear()
  for (const url of localUrls.values()) {
    try {
      URL.revokeObjectURL(url)
    } catch {
      /* ignore */
    }
  }
  localUrls.clear()
}
