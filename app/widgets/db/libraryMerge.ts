// Folding a widget's history into a library entry that already exists.
//
// Pure code shared by BOTH widget-store backends, for the same reason pruneVersions and
// plainWidgetChat are: the cloud driver must never import ./index at runtime (index.ts
// dispatches INTO cloudDb, so that would be a cycle). Type-only imports from ./index are
// erased at build time and are fine.
//
// WHY THIS EXISTS. Archiving a widget dedupes on active code, so re-saving an unchanged
// widget doesn't pile up entries. But "the code matches" was being read as "there is
// nothing here worth keeping": the closing widget's CONVERSATION was dropped along with
// the duplicate, and its record — the only other copy — was then deleted. Because an
// entry is written after every build and carries no chat, the very next close of that
// widget always hit the dedupe, so the thread was destroyed by the ordinary act of
// closing a widget.

import type { LibraryEntry, WidgetChatMessage, WidgetMeta, WidgetVersion } from './index'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import { MAX_CHAT_MESSAGES, pruneVersions } from './prune'
import { mergeChatThreads } from './plainChat'

/** What may be folded into an existing entry. */
export interface LibraryHistoryPatch {
  chat?: WidgetChatMessage[]
  versions?: WidgetVersion[]
  activeVersionId?: string | null
  meta?: WidgetMeta
  origin?: AssetOrigin
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
}

/**
 * Merge `patch` into `entry`, or return null when it would change nothing (so neither
 * backend writes — and replicates — a no-op).
 *
 * ADDITIVE BY CONSTRUCTION. The thread is unioned (see mergeChatThreads) and the
 * identity/provenance fields are filled in only where the entry has none: nothing already
 * recorded is overwritten. `versions` is adopted only when the incoming history is strictly
 * longer, so an entry can gain the commits a copy carries without a shorter copy
 * truncating it.
 */
export function applyLibraryHistoryPatch(entry: LibraryEntry, patch: LibraryHistoryPatch): LibraryEntry | null {
  const next: LibraryEntry = { ...entry }
  let changed = false

  if (patch.chat?.length) {
    const chat = mergeChatThreads(entry.chat, patch.chat, MAX_CHAT_MESSAGES)
    if (JSON.stringify(chat) !== JSON.stringify(entry.chat ?? [])) {
      next.chat = chat
      changed = true
    }
  }
  if (patch.versions?.length && patch.versions.length > entry.versions.length) {
    const activeVersionId = patch.activeVersionId ?? entry.activeVersionId
    next.versions = pruneVersions(patch.versions, activeVersionId)
    next.activeVersionId = activeVersionId
    changed = true
  }
  if (patch.meta && !entry.meta) { next.meta = patch.meta; changed = true }
  if (patch.origin && !entry.origin) { next.origin = patch.origin; changed = true }
  if (patch.lineage && !entry.lineage) { next.lineage = patch.lineage; changed = true }
  if (patch.ancestry?.length && !entry.ancestry?.length) { next.ancestry = patch.ancestry; changed = true }

  if (!changed) return null
  next.updatedAt = Date.now()
  return next
}
