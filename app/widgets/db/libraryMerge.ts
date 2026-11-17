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

import type { LibraryEntry, WidgetChatMessage, WidgetMeta, WidgetRuntimeData, WidgetVersion } from './index'
import type { AssetOrigin } from '~/marketplace/assetTypes'
import type { WidgetLineage } from '~/widgets/lineage'
import type { PublicCommit } from '~/widgets/history'
import type { WidgetApiSpec } from '~/widgets/apiSpec'
import { newerWidgetIcon, type WidgetIconSpec } from '~/widgets/widgetIcon'
import { MAX_CHAT_MESSAGES, pruneVersions } from './prune'
import { mergeChatThreads } from './plainChat'
import type { WidgetDataArchiveBinding } from '~/widgets/dataCollab/archiveBinding'

/** What may be folded into an existing entry. */
export interface LibraryHistoryPatch {
  chat?: WidgetChatMessage[]
  versions?: WidgetVersion[]
  activeVersionId?: string | null
  meta?: WidgetMeta
  origin?: AssetOrigin
  lineage?: WidgetLineage
  ancestry?: PublicCommit[]
  api?: WidgetApiSpec
  icon?: WidgetIconSpec
  sourceWidgetId?: string
  runtimeData?: WidgetRuntimeData
  dataSession?: WidgetDataArchiveBinding
  resumeSource?: true
}

/** Endpoints a spec declares, across all its controllers — the only measure of "more
 *  API" that survives a merge decision. Counted here rather than imported from
 *  apiSpec.ts so this module stays dependency-free for both storage backends. */
function endpointCount(spec: WidgetApiSpec | undefined): number {
  return (spec?.controllers ?? []).reduce((n, c) => n + (c.endpoints?.length ?? 0), 0)
}

/**
 * Merge `patch` into `entry`, or return null when it would change nothing (so neither
 * backend writes — and replicates — a no-op).
 *
 * ADDITIVE BY CONSTRUCTION. The thread is unioned (see mergeChatThreads) and the
 * identity/provenance fields are filled in only where the entry has none: nothing already
 * recorded is overwritten. `versions` is adopted only when the incoming history is strictly
 * longer, so an entry can gain the commits a copy carries without a shorter copy
 * truncating it. Private runtime data is refreshed only by its source instance;
 * that snapshot includes deliberate task deletion and empty input values.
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
  // The API spec follows `versions`, not `meta`: adopted when the entry has none, or
  // when the incoming one declares strictly MORE endpoints. Fill-if-absent alone was
  // not enough — the entry a close dedupes onto is the one written after the last
  // build, so a spec the author hand-edited in the Public API afterwards would be
  // dropped at exactly the moment its record is deleted, which is the chat bug this
  // file exists to fix wearing a different hat. Strictly-more keeps that from
  // becoming a licence to clobber: a copy carrying a smaller spec cannot truncate an
  // entry that already has a bigger one. An in-place edit that adds no endpoint still
  // loses to the archived copy, and that is the deliberate limit of a rule that has
  // no way to tell "newer" from "different".
  if (patch.api && endpointCount(patch.api) > endpointCount(entry.api)) { next.api = patch.api; changed = true }
  // The icon is the one field where the latest wins rather than the first: it is an
  // explicit choice of its owner's, not history, so a widget re-iconed since the entry
  // was written carries the newer pick in (see newerWidgetIcon).
  const icon = newerWidgetIcon(entry.icon, patch.icon)
  if (icon && icon !== entry.icon) { next.icon = icon; changed = true }

  // Runtime data is a replacement snapshot, including deliberate deletions and
  // empty values. Only the same private instance may refresh it; code equality
  // cannot authorize copying one widget's private items into another archive.
  if (patch.sourceWidgetId && patch.sourceWidgetId === entry.sourceWidgetId) {
    if (patch.resumeSource && !entry.resumeSource) { next.resumeSource = true; changed = true }
    if (patch.dataSession) {
      if (JSON.stringify(patch.dataSession) !== JSON.stringify(entry.dataSession) || entry.runtimeData) {
        next.dataSession = JSON.parse(JSON.stringify(patch.dataSession)) as WidgetDataArchiveBinding
        delete next.runtimeData
        changed = true
      }
    } else if (patch.runtimeData && (entry.dataSession || JSON.stringify(patch.runtimeData) !== JSON.stringify(entry.runtimeData))) {
      next.runtimeData = JSON.parse(JSON.stringify(patch.runtimeData)) as WidgetRuntimeData
      delete next.dataSession
      changed = true
    }
  }

  if (!changed) return null
  next.updatedAt = Date.now()
  return next
}
