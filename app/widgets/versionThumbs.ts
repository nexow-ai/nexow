// Every version of a widget gets its own picture, at a URL anyone can compute.
//
//   profile-posts/<authorId>/widget-thumbs/<commitId>.jpg
//
// The path is a pure function of WHO committed it and WHICH commit it is — so nothing has to
// record the URL anywhere: not the version (version docs are append-only), not the published
// history, not the registry. A reader holding a commit (its id and author) can show its
// picture, and a 404 simply means its author's browser never rendered that version.
//
// Why the author's folder: `profile-posts` is public to read and owner-foldered to write
// (0012), so only the commit's author can put a picture at that path — a stranger cannot make
// someone else's v3 look like anything. Deleting the account wipes the folder (0157).
//
// The commit id carries the content hash of the code, so the path of a private widget's
// version is not guessable from outside; it is still a public URL once someone has it, the
// same as a widget icon. Privacy mode never uploads (see shouldUploadVersionThumb).

import { isCommitId } from '~/widgets/commitId'

export const VERSION_THUMB_BUCKET = 'profile-posts'

/**
 * How long a browser may keep a version's picture without asking again. A first picture is
 * kept for a year: a version never changes, so neither does what it looks like. A REPLACED
 * one (the author's Retake) is kept for an hour. Supabase's CDN drops its copy when the file
 * is overwritten, but a browser keeps its copy for as long as it was told, so a replaced
 * picture must not promise a year again. (A browser that cached the first picture can still
 * hold it until that copy expires; the author's own browser is refreshed on the spot.)
 */
export const VERSION_THUMB_CACHE_SECONDS = '31536000'
export const REPLACED_THUMB_CACHE_SECONDS = '3600'

/** The storage path of a commit's picture, or null when either part is unusable. */
export function versionThumbPath(authorId: string | undefined | null, commitId: string | undefined | null): string | null {
  if (!authorId || !/^[0-9a-f-]{8,64}$/i.test(authorId) || !isCommitId(commitId)) return null
  return `${authorId}/widget-thumbs/${commitId}.jpg`
}

/**
 * Whether THIS device should upload the picture it just captured of a version: only in cloud
 * storage, only signed in, and only for a version the signed-in person committed (or that has
 * no author stamp, i.e. was made here before stamping) — the path is the author's folder, and
 * nobody else could write it anyway.
 */
export function shouldUploadVersionThumb(input: {
  cloud: boolean
  me: string | null | undefined
  author: string | null | undefined
}): boolean {
  if (!input.cloud || !input.me) return false
  return !input.author || input.author === input.me
}

/** Commit ids this device has already uploaded a picture for, so a re-capture of the same
 *  version (every reload, every rerender) does not upload it again. */
const STORAGE_KEY = 'nexow-version-thumbs'
const MAX_REMEMBERED = 2000

function readUploaded(): string[] {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

export function versionThumbUploaded(commitId: string): boolean {
  return readUploaded().includes(commitId)
}

export function rememberVersionThumb(commitId: string): void {
  try {
    const next = readUploaded().filter((id) => id !== commitId)
    next.push(commitId)
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(next.slice(-MAX_REMEMBERED)))
  } catch {
    // A full or blocked storage only costs a repeated upload, which the bucket refuses anyway.
  }
}
