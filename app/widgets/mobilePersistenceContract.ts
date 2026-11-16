// The mobile bridge journals one operation per state document or store key.
// Revisions are exact server tokens; never derive them from a device clock.
export interface MobileWidgetMutation {
  operationId: string
  /** null means that a successful read established that no row exists yet. */
  expectedRevision: string | null
  /** Server snapshot time proving absence. Never refresh this from a device clock. */
  expectedAbsentAt?: string
}

export interface MobileWidgetMutationAck {
  operationId: string
  revision: string
}

export interface MobileWidgetStateAck extends MobileWidgetMutationAck {
  ok: true
  state: Record<string, unknown>
}

export interface MobileWidgetStoreAck extends MobileWidgetMutationAck {
  result: true
}

export interface MobileWidgetDocument {
  revision: string | null
  deleted: boolean
  /** State object or store value; null for an absent/deleted document. */
  value: unknown
  /** Server observation time; an explicit local choice may refresh absence proof. */
  observedAt?: string
}

export interface MobileWidgetConflictData {
  code: 'widget_data_conflict'
  operationId: string
  document: MobileWidgetDocument
}

export interface MobileWidgetPersistenceSnapshot {
  /** Present only after the required state AND full store reads succeeded. */
  persistenceLoaded: true
  /** Server time after successful hydration. Optional only for legacy snapshots. */
  readAt?: string
  stateRevision: string | null
  /** Deleted keys retain their revision without exposing their removed value. */
  storeRevisions: Record<string, string>
}
