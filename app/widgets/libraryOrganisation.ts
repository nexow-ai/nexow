// How the widget Library is ORGANISED: which cards it shows, which of the old automatic
// copies are safe to clean up, and the folder model. Pure, so the panel and the cleanup
// agree on one answer and both can be tested without a DOM or a database.
//
// THE PROBLEM THIS ANSWERS. The Library used to file a new card after every build, so a
// widget iterated ten times was ten cards, and the owner could not tell which one to
// keep, which were the same widget, or where the one they liked had gone. Three rules
// replace that:
//
//   1. A live widget owns ONE living card, refreshed by every build (useWidgetLibrary).
//   2. What the owner decided (favorite, folders, a pinned version) is never folded away
//      and never cleaned up.
//   3. An old automatic copy is redundant — and only then offered for cleanup — when a
//      newer card of the same widget still holds the version it shows.

import { commitIdOf } from '~/widgets/commitId'
import { isDraftEntry, type LibraryEntry } from '~/widgets/db/types'

/** One folder of the Library (Gmail-label style: an entry may sit in several). */
export interface LibraryFolder {
  id: string
  name: string
  /** Index into FOLDER_COLORS. */
  color: number
}

/** Which "mailbox" of the Library is showing. */
export type LibraryView = 'all' | 'favorites' | 'saved' | `folder:${string}`

/** Folder swatches: Tailwind text classes, static so the JIT sees them. */
export const FOLDER_COLORS = [
  'text-sky-400',
  'text-emerald-400',
  'text-amber-400',
  'text-rose-400',
  'text-violet-400',
  'text-orange-400',
  'text-teal-400',
  'text-fuchsia-400'
] as const

export function isLibraryFolderList(value: unknown): value is LibraryFolder[] {
  return Array.isArray(value) && value.every((f) =>
    !!f && typeof f === 'object'
    && typeof (f as LibraryFolder).id === 'string'
    && typeof (f as LibraryFolder).name === 'string'
    && typeof (f as LibraryFolder).color === 'number')
}

/** True when the owner has decided something about this entry: it is theirs to keep. */
export function isOrganised(entry: Pick<LibraryEntry, 'favorite' | 'pinned' | 'folderIds'>): boolean {
  return !!entry.favorite || !!entry.pinned || !!entry.folderIds?.length
}

/**
 * Which widget an entry is a card of. `lineage.id` is the identity a widget keeps across
 * copies, archives and installs (a fork deliberately gets a new one). Entries without one
 * stand alone rather than being lumped together. A pinned version is its own card by
 * definition: the owner saved it to see it.
 */
export function libraryFamilyKey(entry: LibraryEntry): string {
  if (entry.pinned) return `entry:${entry.id}`
  return entry.lineage?.id ?? `entry:${entry.id}`
}

export interface LibraryCard {
  key: string
  /** The entry the card shows. */
  entry: LibraryEntry
  /** Older automatic copies of the same widget, newest first (folded under the card). */
  olderCopies: LibraryEntry[]
}

const newestFirst = (a: LibraryEntry, b: LibraryEntry) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0)

/**
 * The cards of a list of entries. Each family shows its newest entry; its older copies fold
 * under it UNLESS the owner organised them (starred, filed, pinned), in which case they are
 * cards of their own: something the owner chose to keep is never hidden behind a chevron.
 */
export function libraryCards(entries: readonly LibraryEntry[]): LibraryCard[] {
  const byKey = new Map<string, LibraryEntry[]>()
  for (const e of entries) {
    const key = libraryFamilyKey(e)
    const members = byKey.get(key)
    if (members) members.push(e)
    else byKey.set(key, [e])
  }
  const cards: LibraryCard[] = []
  for (const [key, members] of byKey) {
    const [head, ...rest] = [...members].sort(newestFirst)
    const olderCopies: LibraryEntry[] = []
    for (const e of rest) {
      if (isOrganised(e)) cards.push({ key: `entry:${e.id}`, entry: e, olderCopies: [] })
      else olderCopies.push(e)
    }
    cards.push({ key, entry: head!, olderCopies })
  }
  return cards
}

function activeVersionOf(entry: LibraryEntry) {
  return entry.versions.find((v) => v.id === entry.activeVersionId) ?? entry.versions.at(-1)
}

/** Does `newer` still hold the version `older` shows? By id, or by commit (ids are re-minted
 *  on copy; the commit name is not). */
function holdsVersionOf(newer: LibraryEntry, older: LibraryEntry): boolean {
  const shown = activeVersionOf(older)
  if (!shown) return false
  if (newer.versions.some((v) => v.id === shown.id)) return true
  const commit = commitIdOf(shown)
  return newer.versions.some((v) => commitIdOf(v) === commit)
}

/** Private state an entry carries for ITS instance — a different instance cannot stand in. */
function carriesInstanceState(entry: LibraryEntry): boolean {
  return !!entry.resumeSource || !!entry.runtimeData || !!entry.dataSession
}

/**
 * The old automatic copies that are safe to delete: never organised, never a draft (a
 * draft is a conversation with no build — nothing newer "holds" it), and whose shown
 * version a NEWER card of the same widget still holds. A copy carrying a closed instance's
 * private data or resume link is only redundant against a newer card of that same instance.
 */
export function redundantLibraryCopies(entries: readonly LibraryEntry[]): LibraryEntry[] {
  const out: LibraryEntry[] = []
  const byKey = new Map<string, LibraryEntry[]>()
  for (const e of entries) {
    if (e.pinned || !e.lineage?.id) {
      // No family to be redundant within: lineage-less entries are matched by instance.
      if (e.pinned || !e.sourceWidgetId) continue
    }
    const key = e.lineage?.id ?? `source:${e.sourceWidgetId}`
    const members = byKey.get(key)
    if (members) members.push(e)
    else byKey.set(key, [e])
  }
  for (const members of byKey.values()) {
    const sorted = [...members].sort(newestFirst)
    sorted.forEach((older, i) => {
      if (i === 0 || isOrganised(older) || isDraftEntry(older) || !older.versions.length) return
      const covered = sorted.slice(0, i).some((newer) =>
        (!carriesInstanceState(older)
          || (newer.sourceWidgetId === older.sourceWidgetId && (!older.resumeSource || !!newer.resumeSource)))
        && holdsVersionOf(newer, older))
      if (covered) out.push(older)
    })
  }
  return out
}

/** Bare relative age: "5m", "2h", "3d", then a date past a week. */
export function libraryAgeStamp(then: number, now = Date.now()): string {
  const mins = Math.max(0, Math.floor((now - then) / 60000))
  if (mins < 60) return `${mins}m`
  if (mins < 1440) return `${Math.floor(mins / 60)}h`
  if (mins < 10080) return `${Math.floor(mins / 1440)}d`
  return new Date(then).toLocaleDateString()
}

/** The commit a pinned copy shows, keyed by its widget, so the history can say which
 *  versions are already saved. */
export function savedVersionKeys(entries: readonly LibraryEntry[]): Set<string> {
  const keys = new Set<string>()
  for (const e of entries) {
    if (!e.pinned) continue
    const shown = activeVersionOf(e)
    if (shown) keys.add(`${e.lineage?.id ?? ''}:${commitIdOf(shown)}`)
  }
  return keys
}
