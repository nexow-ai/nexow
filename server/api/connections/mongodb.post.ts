// MongoDB proxy. MongoDB speaks its own binary protocol over TCP (no HTTP
// interface on the server product) — unreachable from a browser — so this route
// drives the official `mongodb` driver on the client's behalf. The driver is
// imported lazily INSIDE the handler so the (large) driver is only loaded when a
// MongoDB connection is actually used — on Cloudflare Workers the bundle pays for
// it once on first use, and every other request never touches it. (Workers compat
// for the driver rides nodejs_compat; Atlas-style mongodb+srv URIs need DNS SRV
// which nodejs_compat provides via node:dns.) Credentials transit this route but
// are never persisted or logged server-side.
//
// SAFETY: this is the authoritative read-only boundary. The command originates in
// untrusted (AI-generated) widget code as a JSON DSL string (see
// server/utils/mongodb.ts): only the read ops find/aggregate/countDocuments/
// distinct/ping exist, aggregate pipelines are deep-scanned for the writing
// $out/$merge stages, and the result is capped (limit clamp + a $limit stage
// appended to every pipeline). A maxTimeMS bounds runaway queries and a short
// serverSelectionTimeoutMS bounds unreachable clusters. One-shot client per
// request, always closed.

import {
  MONGO_MAX_DOCS,
  cappedPipeline,
  mapMongoRows,
  mongoError,
  mongoUri,
  mongoUriHosts,
  parseMongoCommand,
  type MongoCommand
} from '../../utils/mongodb'
import { isRefusedDbHost, PRIVATE_DB_HOST_MESSAGE } from '../../utils/net/privateHost'

interface MongoProxyBody {
  uri?: string
  /** Default database; falls back to the database in the URI path. */
  database?: string
  /** The JSON command DSL string (QueryParams.sql on the app side). */
  command?: string
  /** Document cap; clamped to MONGO_MAX_DOCS. */
  limit?: number
}

const SERVER_SELECTION_TIMEOUT_MS = 10_000
const CONNECT_TIMEOUT_MS = 10_000
const MAX_TIME_MS = 15_000

export default defineEventHandler(async (event) => {
  const body = await readBody<MongoProxyBody>(event)

  let uri: string
  let cmd: MongoCommand
  try {
    uri = mongoUri(body?.uri)
    const maxDocs = Math.min(Math.max(Math.floor(body?.limit ?? MONGO_MAX_DOCS) || MONGO_MAX_DOCS, 1), MONGO_MAX_DOCS)
    cmd = parseMongoCommand(body?.command ?? '', maxDocs)
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }
  if (mongoUriHosts(uri).some(isRefusedDbHost)) {
    throw createError({ statusCode: 400, statusMessage: PRIVATE_DB_HOST_MESSAGE })
  }

  // Lazy driver import: every other request to this Worker never loads mongodb.
  const { MongoClient } = await import('mongodb')

  const client = new MongoClient(uri, {
    serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
    connectTimeoutMS: CONNECT_TIMEOUT_MS
  })

  try {
    await client.connect()
    const database = (body?.database ?? '').trim()
    const db = database ? client.db(database) : client.db()

    if (cmd.op === 'ping') {
      // validate()'s connectivity check: proves the URI + credentials + database
      // without touching a collection.
      await db.command({ ping: 1 })
      return { columns: ['ok'], rows: [{ ok: 1 }], rowCount: 1 }
    }

    const coll = db.collection(cmd.collection)
    if (cmd.op === 'find') {
      const docs = await coll
        .find(cmd.filter, {
          projection: cmd.projection,
          sort: cmd.sort as never,
          limit: cmd.limit,
          maxTimeMS: MAX_TIME_MS
        })
        .toArray()
      return mapMongoRows(docs, cmd.limit)
    }
    if (cmd.op === 'aggregate') {
      const docs = await coll.aggregate(cappedPipeline(cmd.pipeline!, cmd.limit), { maxTimeMS: MAX_TIME_MS }).toArray()
      return mapMongoRows(docs, cmd.limit)
    }
    if (cmd.op === 'countDocuments') {
      const count = await coll.countDocuments(cmd.filter, { maxTimeMS: MAX_TIME_MS })
      return { columns: ['count'], rows: [{ count }], rowCount: 1 }
    }
    // distinct: one row per value, keyed by the requested field name so the
    // column header reads naturally in a table widget.
    const values = (await coll.distinct(cmd.key!, cmd.filter)).slice(0, cmd.limit)
    return { columns: [cmd.key!], rows: values.map((v) => ({ [cmd.key!]: v })), rowCount: values.length }
  } catch (err) {
    const { statusCode, statusMessage } = mongoError(err)
    throw createError({ statusCode, statusMessage })
  } finally {
    await client.close().catch(() => {})
  }
})
