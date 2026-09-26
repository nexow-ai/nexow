// Joining one widget's connections with their vault credentials, for the mobile
// widget frame.
//
// On the web the join happens in the browser: connectionDb reads the metadata
// docs from the replicated cache and the credentials from the vault cache the
// tab hydrated with /api/vault/list. The phone's WebView has neither — no cookie
// session, no replication, no vault cache — so the frame asks for the joined
// list in one Bearer-authenticated request instead. This is the pure half of
// that route: the same shape connectionDb's openCloudConnection produces,
// including the `credentialsUnavailable` marker for a doc whose secret exists
// but could not be read here.
//
// SCOPED TO THE WIDGET. The web's listing hands the tab every credential the
// account owns, because the tab runs every widget. A frame runs ONE widget, so it
// gets the venues that widget names (scanWidgetCode — the same static read the
// connections popover uses) and nothing else: a phone showing a weather widget
// never receives the OANDA token. A widget that names no venue at all is the one
// exception — `ctx.data.history({ symbol })` with no `provider:` resolves to
// whichever connected venue can answer (defaultProviderFor), which needs the
// list to choose from — so it gets the whole list, exactly as the tab does.

import type { H3Event } from 'h3'
import { scanWidgetCode } from '~/connections/scanWidgetCode'
import { canonicalVenueId } from '~/connections/connectionTypes'
import type { WidgetFile } from '~/widgets/files'
import { decryptSecret } from './secretBox'
import type { VaultRow } from './vaultRows'

export interface ConnectionDocRow {
  doc_id?: string | null
  data: unknown
}

/** A connection as the frame's useConnections expects it — the metadata doc with
 *  its credentials put back. */
export type JoinedConnection = Record<string, unknown> & {
  id: string
  venueId: string
  credentials: Record<string, string>
  credentialsUnavailable?: boolean
}

export interface JoinedListing {
  connections: JoinedConnection[]
  /** Secret names that exist but did not decrypt with this deployment's key. */
  undecryptable: string[]
}

export function connectionSecretName(connectionId: string): string {
  return `connection:${connectionId}`
}

/**
 * The venues a widget names explicitly across all its files, canonicalised
 * (a stored `polygon_io` still resolves to `massive`). Empty when it names none —
 * the caller reads that as "every venue", see the module comment.
 */
export function widgetVenueScope(code: string, files: WidgetFile[] = []): Set<string> {
  const scope = new Set<string>()
  for (const source of [code, ...files.map((f) => f.code)]) {
    for (const id of scanWidgetCode(source).venueIds) scope.add(canonicalVenueId(id))
  }
  return scope
}

function parseCredentials(value: string): Record<string, string> | null {
  try {
    const parsed = JSON.parse(value)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, string>
    }
  } catch {
    /* fall through */
  }
  return null
}

/**
 * Join [docs] with [rows], keeping only the venues in [scope] (all of them when
 * the scope is empty). [open] decrypts one row; the default runs the real
 * secretBox, tests hand in a fake. A row that fails to open is reported in
 * `undecryptable` and its connection is marked, exactly as the web's listing
 * marks a doc whose vault read produced nothing. Rows outside the scope are
 * never opened at all.
 */
export async function joinMobileConnections(
  docs: ConnectionDocRow[],
  rows: VaultRow[],
  scope: Set<string> = new Set(),
  open: (row: VaultRow) => Promise<string> = (row) => decryptSecret(row.ciphertext, row.iv)
): Promise<JoinedListing> {
  const byName = new Map(rows.map((r) => [r.name, r]))
  const connections: JoinedConnection[] = []
  const undecryptable: string[] = []

  for (const docRow of docs) {
    const data = docRow.data
    if (!data || typeof data !== 'object' || Array.isArray(data)) continue
    const doc = data as Record<string, unknown>
    const id = typeof doc.id === 'string' && doc.id ? doc.id : (docRow.doc_id ?? '')
    const venueId = typeof doc.venueId === 'string' ? canonicalVenueId(doc.venueId) : ''
    if (!id || !venueId) continue
    if (scope.size && !scope.has(venueId)) continue

    const { hasCredentials, ...meta } = doc
    const secretName = connectionSecretName(id)
    const row = byName.get(secretName)
    let credentials: Record<string, string> = {}
    if (row) {
      try {
        credentials = parseCredentials(await open(row)) ?? {}
      } catch {
        undecryptable.push(secretName)
      }
    }

    const joined: JoinedConnection = { ...meta, id, venueId, credentials }
    // The doc says the vault HOLDS a secret, and none came back: degraded, not
    // keyless. The frame refuses the venue call instead of sending nothing
    // upstream and blaming the venue for the 400 (see ~/connections/credentials).
    if (hasCredentials === true && !Object.keys(credentials).length) joined.credentialsUnavailable = true
    connections.push(joined)
  }

  return { connections, undecryptable }
}

/** The event-bound decryptor, for the route. */
export function secretOpener(event: H3Event): (row: VaultRow) => Promise<string> {
  return (row) => decryptSecret(row.ciphertext, row.iv, event)
}
