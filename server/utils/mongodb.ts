// Server-only MongoDB helpers: the JSON command-DSL parser/validator, the
// read-only pipeline guard, the URI checker, the document→row normalizer and the
// error mapper. Kept out of app/ (browser) code so the guard is the AUTHORITATIVE
// boundary — a widget's command transits the proxy route, and the proxy (not the
// client adapter) decides what may run. The network (the `mongodb` driver) lives
// in the route; everything here is pure and unit-tested.
//
// WHY A JSON DSL. MongoDB is NoSQL — there is no SQL string to guard — but it
// rides the SAME ctx.data.query surface as the SQL venues so widgets read every
// database the one way. The QueryParams.sql string must therefore parse as JSON:
//
//   { "collection": "trades", "op": "find", "filter": { "symbol": "BTCUSD" },
//     "projection": { "_id": 0 }, "sort": { "ts": -1 }, "limit": 100 }
//
// Ops: "find" | "aggregate" (+ "pipeline") | "countDocuments" | "distinct"
// (+ "key") | "ping" (validation-only connectivity check). Read-only is enforced
// STRUCTURALLY: only those read ops exist in the DSL — there is no insert/update/
// delete to smuggle — and aggregate pipelines are deep-scanned for the two stages
// that write ($out / $merge), wherever they nest ($facet, $lookup sub-pipelines).

/** The read ops a widget may run. `ping` exists so validate() can prove the URI +
 *  credentials with `db.command({ ping: 1 })` without touching a collection. */
export const MONGO_OPS = ['find', 'aggregate', 'countDocuments', 'distinct', 'ping'] as const
export type MongoOp = (typeof MONGO_OPS)[number]

/** Hard ceiling on documents returned to a widget, regardless of the requested
 *  limit. Lower than the SQL venues' 50k row cap because documents are arbitrarily
 *  nested — 10k documents is already a heavy payload across the HTTP hop. */
export const MONGO_MAX_DOCS = 10_000

/** A parsed, validated, clamped command — the only shape the route executes. */
export interface MongoCommand {
  op: MongoOp
  collection: string
  filter: Record<string, unknown>
  projection?: Record<string, unknown>
  sort?: Record<string, unknown>
  /** Always present and clamped to [1, maxDocs]. */
  limit: number
  pipeline?: Record<string, unknown>[]
  key?: string
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Deep-scan an aggregate pipeline for the writing stages. $out and $merge are the
 *  ONLY aggregation stages that persist results; everything else reads. Scanning
 *  every nested object/array (not just top-level stages) closes the $facet /
 *  $lookup / $unionWith sub-pipeline routes too. Throws on a hit. */
export function assertReadOnlyPipeline(pipeline: unknown): void {
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    if (!isPlainObject(node)) return
    for (const [k, v] of Object.entries(node)) {
      if (k === '$out' || k === '$merge') {
        throw new Error(`Read-only connection: the ${k} aggregation stage writes and is not allowed`)
      }
      walk(v)
    }
  }
  walk(pipeline)
}

/** Append a `$limit` cap to a pipeline so an aggregate can never stream an
 *  unbounded result. Appending after any user `$limit` is safe — the smaller
 *  limit wins. */
export function cappedPipeline(pipeline: Record<string, unknown>[], maxDocs: number): Record<string, unknown>[] {
  return [...pipeline, { $limit: maxDocs }]
}

const DSL_HINT =
  'MongoDB queries are JSON commands, e.g. {"collection":"trades","op":"find","filter":{"symbol":"BTCUSD"},"limit":100}'

/** Parse + validate the widget's JSON command string into a MongoCommand, clamping
 *  the limit to `maxDocs`. Throws with a human-readable message on anything that
 *  is not a well-formed read command — the route turns that into a 400 before any
 *  network is touched. */
export function parseMongoCommand(raw: string, maxDocs = MONGO_MAX_DOCS): MongoCommand {
  let parsed: unknown
  try {
    parsed = JSON.parse((raw || '').trim())
  } catch {
    throw new Error(`${DSL_HINT} — the query did not parse as JSON`)
  }
  if (!isPlainObject(parsed)) throw new Error(`${DSL_HINT} — the query must be a JSON object`)

  const op = parsed.op
  if (typeof op !== 'string' || !(MONGO_OPS as readonly string[]).includes(op)) {
    throw new Error('MongoDB "op" must be one of find | aggregate | countDocuments | distinct')
  }

  const collection = typeof parsed.collection === 'string' ? parsed.collection.trim() : ''
  if (!collection && op !== 'ping') {
    throw new Error('MongoDB command needs a "collection" name')
  }

  for (const k of ['filter', 'projection', 'sort'] as const) {
    if (parsed[k] !== undefined && !isPlainObject(parsed[k])) {
      throw new Error(`MongoDB "${k}" must be a JSON object`)
    }
  }

  const rawLimit = parsed.limit
  if (rawLimit !== undefined && (typeof rawLimit !== 'number' || !Number.isFinite(rawLimit))) {
    throw new Error('MongoDB "limit" must be a number')
  }
  const limit = Math.min(Math.max(Math.floor((rawLimit as number) ?? maxDocs) || maxDocs, 1), maxDocs)

  const cmd: MongoCommand = {
    op: op as MongoOp,
    collection,
    filter: (parsed.filter as Record<string, unknown>) ?? {},
    limit
  }
  if (parsed.projection) cmd.projection = parsed.projection as Record<string, unknown>
  if (parsed.sort) cmd.sort = parsed.sort as Record<string, unknown>

  if (op === 'aggregate') {
    const pipeline = parsed.pipeline
    if (!Array.isArray(pipeline) || !pipeline.every(isPlainObject)) {
      throw new Error('MongoDB "aggregate" needs a "pipeline" array of stage objects')
    }
    assertReadOnlyPipeline(pipeline)
    cmd.pipeline = pipeline as Record<string, unknown>[]
  }

  if (op === 'distinct') {
    if (typeof parsed.key !== 'string' || !parsed.key.trim()) {
      throw new Error('MongoDB "distinct" needs a "key" field name')
    }
    cmd.key = parsed.key.trim()
  }

  return cmd
}

/** Validate a user-supplied connection URI: it must be a mongodb:// or
 *  mongodb+srv:// URL. Private hosts are refused separately, in the route, with
 *  mongoUriHosts + isRefusedDbHost. Returns the trimmed URI verbatim (it carries
 *  credentials + options the driver needs intact). */
export function mongoUri(raw: string | undefined): string {
  const input = (raw || '').trim()
  if (!input) throw new Error('MongoDB connection URI is required')
  if (!/^mongodb(\+srv)?:\/\//i.test(input)) {
    throw new Error('MongoDB URI must start with mongodb:// or mongodb+srv://')
  }
  return input
}

/** Every host a mongodb:// or mongodb+srv:// URI names, without ports:
 *  `mongodb://u:p@h1:27017,[::1]:27018/db?x` → ['h1', '[::1]']. Anything unparseable comes
 *  back as-is, and isPrivateHost refuses it (fail closed). */
export function mongoUriHosts(uri: string): string[] {
  const authority = uri.replace(/^mongodb(\+srv)?:\/\//i, '').split(/[/?]/, 1)[0] ?? ''
  return authority
    .slice(authority.lastIndexOf('@') + 1)
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean)
    .map((host) => (host.startsWith('[') ? host.slice(0, host.indexOf(']') + 1) : host.replace(/:\d*$/, '')))
}

/** The normalized query result shape returned to the browser adapter (mirrors the
 *  app-side `QueryResult` without importing it across the app/server boundary). */
export interface MongoQueryResult {
  columns: string[]
  rows: Record<string, unknown>[]
  rowCount: number
}

/** Normalize an array of documents into the QueryResult shape, capped to
 *  `maxRows`. Documents have no schema, so `columns` is the union of top-level
 *  keys in first-seen order. Rows cross the HTTP hop — and thus JSON
 *  serialization — so BSON types with a toJSON (ObjectId → hex string, Date → ISO
 *  string) arrive as plain JSON; nested documents stay nested objects. */
export function mapMongoRows(docs: unknown[], maxRows = MONGO_MAX_DOCS): MongoQueryResult {
  const all = Array.isArray(docs) ? (docs as Record<string, unknown>[]) : []
  const rows = all.length > maxRows ? all.slice(0, maxRows) : all
  const seen = new Set<string>()
  for (const row of rows) {
    if (isPlainObject(row)) for (const k of Object.keys(row)) seen.add(k)
  }
  return { columns: [...seen], rows, rowCount: rows.length }
}

/** Map a `mongodb` driver failure to a `{ statusCode, statusMessage }`. Server
 *  selection failures (bad host, unreachable cluster) and auth failures are the
 *  user's to fix (400); everything else is an upstream error (502). Driver errors
 *  carry a `name` (e.g. MongoServerSelectionError) and server errors a numeric
 *  `code` / `codeName`. */
export function mongoError(err: unknown): { statusCode: number; statusMessage: string } {
  const e = err as { name?: string; code?: number | string; codeName?: string; message?: string }
  const message = (e?.message || 'MongoDB request failed').toString().split('\n')[0]!.slice(0, 300)

  if (e?.name === 'MongoServerSelectionError' || e?.name === 'MongoNetworkError' || e?.name === 'MongoNetworkTimeoutError') {
    return { statusCode: 400, statusMessage: 'Could not reach MongoDB — check the connection URI (host, replica set, network access list)' }
  }
  if (e?.name === 'MongoParseError') {
    return { statusCode: 400, statusMessage: 'Malformed MongoDB connection URI' }
  }
  if (e?.code === 18 || e?.codeName === 'AuthenticationFailed') {
    return { statusCode: 400, statusMessage: 'MongoDB authentication failed — check the username and password in the URI' }
  }
  if (e?.code === 13 || e?.codeName === 'Unauthorized') {
    return { statusCode: 400, statusMessage: 'This MongoDB user is not authorized for that database/collection' }
  }
  return { statusCode: 502, statusMessage: message }
}
