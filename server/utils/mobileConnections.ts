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
// connections popover uses) plus the venues its runtime has already asked for
// (the widget head's `venues`, recorded by the bridge on every device — see
// useWidgetConnections), and nothing else: a phone showing a weather widget
// never receives the OANDA token.
//
// The static scan only sees `provider: '<literal>'`. Any call that leaves the
// venue to the runtime — no `provider:` at all (`ctx.data.history({ symbol })`
// resolves through defaultProviderFor, which needs the list to choose from), a
// computed one (`provider: venue`), or `ctx.data` handed around under another
// name — gets the whole list, exactly as the tab does. Scoping a widget like
// that to the venues it happened to spell out is what made an OANDA widget say
// "Connect OANDA" on the phone while the web tab read OANDA fine.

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

/** The ctx.data methods that route to a venue (the keyless `http` / `asset`
 *  proxy never does). Mirrors the `data` object in ~/widgets/sandbox. */
const VENUE_METHODS = new Set([
  'history', 'account', 'positions', 'order', 'closePosition', 'query', 'sheet', 'sheetTabs',
  'collections', 'collection', 'search', 'retrieve', 'scroll', 'count', 'upsert', 'delete',
  'feed', 'optionsChain', 'economy', 'venueGet', 'venueSend', 'mcpTools', 'mcpCall', 'scrape', 'customApi', 'subscribe'
])

const PROVIDER_KEY = /\bprovider\s*:/g
const PROVIDER_LITERAL = /^provider\s*:\s*(['"`])[\w-]+\1/
const PROVIDER_SHORTHAND = /[{,]\s*provider\s*[,}]/
/** `ctx.data.<method>(` or, after `const { data } = ctx`, `data.<method>(`. */
const DATA_CALL = /\b(?:ctx\s*\.\s*)?data\s*(?:\?\.|\.)\s*(\w+)\s*\(/g
/** `ctx.data` NOT immediately followed by a method call: aliased or passed on. */
const DATA_ALIASED = /\bctx\s*\.\s*data\b(?!\s*(?:\?\.|\.)\s*\w+\s*\()/

/** The argument text of the call whose `(` sits just before [from]: up to the
 *  matching `)`, or a bounded window when the source is unbalanced. */
function callArguments(code: string, from: number): string {
  let depth = 1
  const end = Math.min(code.length, from + 4000)
  for (let i = from; i < end; i++) {
    const ch = code[i]
    if (ch === '(' || ch === '{' || ch === '[') depth++
    else if (ch === ')' || ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return code.slice(from, i)
    }
  }
  return code.slice(from, end)
}

/**
 * Whether [code] leaves any venue choice to the runtime — a venue call without a
 * `provider:` literal, a computed provider, or `ctx.data` used under another name.
 * Deliberately generous: a false positive hands the owner's own widget the list
 * the web tab already holds; a false negative is the "Connect X" bug.
 */
export function leavesVenueToRuntime(code: string): boolean {
  if (!code) return false
  for (const m of code.matchAll(PROVIDER_KEY)) {
    if (!PROVIDER_LITERAL.test(code.slice(m.index))) return true
  }
  if (PROVIDER_SHORTHAND.test(code)) return true
  if (DATA_ALIASED.test(code)) return true
  for (const m of code.matchAll(DATA_CALL)) {
    if (!VENUE_METHODS.has(m[1]!)) continue
    const args = callArguments(code, m.index + m[0].length)
    // No provider in the call itself: the venue comes from defaultProviderFor, or
    // from an options object built elsewhere. Either way the scan cannot name it.
    if (!/\bprovider\b/.test(args)) return true
  }
  return false
}

/**
 * The venues one widget may be handed, canonicalised (a stored `polygon_io` still
 * resolves to `massive`): the `provider:` literals across all its files plus the
 * venues its runtime recorded on the widget head ([recorded]). EMPTY MEANS EVERY
 * VENUE — returned when the code names none, or leaves any choice to the runtime
 * (leavesVenueToRuntime); see the module comment.
 */
export function widgetVenueScope(code: string, files: WidgetFile[] = [], recorded: readonly string[] = []): Set<string> {
  const sources = [code, ...files.map((f) => f.code)]
  if (sources.some(leavesVenueToRuntime)) return new Set()
  const scope = new Set<string>()
  for (const source of sources) {
    for (const id of scanWidgetCode(source).venueIds) scope.add(canonicalVenueId(id))
  }
  // No literal at all: the runtime picks every venue (defaultProviderFor).
  if (!scope.size) return scope
  for (const id of recorded) {
    if (typeof id === 'string' && id) scope.add(canonicalVenueId(id))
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
