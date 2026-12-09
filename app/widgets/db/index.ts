// IndexedDB persistence for agentic widgets. The heavy data — generated code and
// the full prompt/code version history — lives here, keyed by widget id, kept out
// of the localStorage dashboards blob (which stays lean, geometry-only).
//
// Version control: `versions` is append-only up to MAX_VERSIONS; restoring an old
// prompt/code is just setActiveVersion(); iterating from a version threads
// `parentId`. Once the cap is hit, pruneVersions() drops the oldest non-essential
// snapshots while preserving the active version and its parent chain.
//
// Each read-modify-write mutator runs inside a single IndexedDB transaction so a
// concurrent writer (manual save during a generation, or a second tab) can't read
// a stale record and clobber the other's write (SCALABILITY_FINDINGS #25).
//
// DUAL-BACKEND DISPATCH: this module is the driver seam. Every exported async
// function branches on the storage mode at call time — in cloud mode (the signed-in
// default) it forwards to the identically-named implementation in ~/sync/cloudDb,
// which runs the same read-modify-write logic against the in-memory doc cache and
// enqueues the touched docs into the outbox (flushed as one batched Supabase
// upsert); in privacy/local mode the IndexedDB code below runs unchanged. Callers
// never know which backend served them, and getDb() itself stays IDB-only — in
// cloud mode nothing reaches it through these functions.
//
// The store is split by concern (types, connection, records, logs, state, library,
// savedLayouts, backup); this file is its public surface and re-exports exactly what
// the single module used to export.

export { newId, pruneVersions } from './prune'
export { titledMeta, withAuthorCategory, withKeptTitle } from './meta'
export { mergeChatThreads } from './plainChat'
export type { LibraryHistoryPatch } from './libraryMerge'
export { reboundLibraryEntry } from './libraryMerge'

export { isDraftEntry } from './types'
export type { LibraryEntry, LibraryEntryOrganisation, ScreenLibraryEntry, ScreenResumeSource, WidgetAutoTrade, WidgetChatAction, WidgetChatAttachment, WidgetChatAuthor, WidgetChatMessage, WidgetChatSummary, WidgetLogEntry, WidgetMeta, WidgetRecord, WidgetRuntimeData, WidgetThumbnail, WidgetVersion, WidgetVersionOrigin, WidgetVersionProvenance, WorkspaceLibraryEntry } from './types'
export { getDb } from './connection'
export { addCheckedOutVersion, addVersion, createWidgetRecord, deleteWidgetRecord, getActiveVersion, getAllPendingIcons, getAllWidgetIcons, getAllWidgetIds, getWidgetRecord, setActiveVersion, setWidgetAgentModels, setWidgetApiSpec, setWidgetApp, setWidgetAutoTrade, setWidgetChat, setWidgetDataCalls, setWidgetDraft, setWidgetIcon, setWidgetIconPending, setWidgetMeta, setWidgetPwa, setWidgetRepo, setWidgetTitle, setWidgetVenues, stampWidgetRecordOrigin, updateVersionCode } from './records'
export type { AddVersionInput, AddVersionProvenance } from './records'
export { clearVersionLogs, getVersionLogs, restoreWidgetFromRecycle, saveVersionLogs, snapshotWidgetForRecycle } from './logs'
export type { RecycledWidget } from './logs'
export { deleteWidgetDataItem, deleteWidgetState, getWidgetDataItem, getWidgetState, listWidgetData, putWidgetDataItem, setWidgetState } from './state'
export type { WidgetDataItem, WidgetStateRecord } from './state'
export { bindLibraryEntrySource, copyThumbnail, deleteLibraryEntry, deleteThumbnail, getAllThumbnails, getLibrary, getThumbnail, mergeLibraryEntryHistory, organizeLibraryEntry, refreshLibraryEntry, renameLibraryEntry, saveThumbnail, saveToLibrary, setLibraryEntryCategory, stampLibraryEntryOrigin } from './library'
export { applyLibraryOrganisation, applyLibraryRefresh } from './libraryMerge'
export { deleteGroupLibraryEntry, deleteScreenLibraryEntry, deleteWorkspaceLibraryEntry, getGroupLibrary, getScreenLibrary, getWorkspaceLibrary, renameGroupLibraryEntry, saveGroupToLibrary, saveScreenToLibrary, saveWorkspaceToLibrary, updateScreenLibraryEntry, updateWorkspaceLibraryEntry } from './savedLayouts'
export type { GroupLibraryEntry, GroupLibraryMember } from './savedLayouts'
export { exportWidgetDb, importWidgetDb } from './backup'
export type { WidgetDbDump } from './backup'
