// BigQuery REST proxy. NO DRIVER: Google's @google-cloud/bigquery client is far
// too heavy for the Cloudflare Workers bundle, but BigQuery is a plain REST API
// once you hold an OAuth token — so this route is pure fetch. The user pastes a
// service-account JSON key; the route mints the token itself (RS256-signed JWT
// via node:crypto — available on Workers with nodejs_compat — exchanged at
// oauth2.googleapis.com), caching it ~50min per client_email so one signature
// serves many queries. The key transits this route but is never persisted or
// logged server-side.
//
// SAFETY: read-only twice over. The minted token carries ONLY the
// bigquery.readonly scope, so Google itself refuses DML/DDL no matter what SQL
// arrives — that scope is the authoritative boundary. The lexical guard
// (isReadOnlyBigquerySql) is defense in depth on top, and maxResults caps the
// result set. jobs.query runs synchronously up to a timeout; if the job is still
// running the route polls getQueryResults (a long-poll — no sleeping) a bounded
// number of times. The guard, JWT/crypto helpers, token cache, result mapper and
// error mapper live in server/utils/bigquery.ts (pure + unit-tested).

import { GOOGLE_TOKEN_URL, parseServiceAccount, type ServiceAccount } from '../../utils/googleAuth'
import {
  BIGQUERY_MAX_ROWS,
  bigqueryError,
  getCachedBigqueryToken,
  isReadOnlyBigquerySql,
  mapBigqueryResult,
  setCachedBigqueryToken,
  signBigqueryJwt,
  type BigqueryField,
  type BigqueryRow
} from '../../utils/bigquery'

interface BigqueryProxyBody {
  projectId?: string
  /** The full pasted service-account JSON key. */
  serviceAccountJson?: string
  /** Default dataset for unqualified table names. */
  dataset?: string
  sql?: string
  /** Row cap; clamped to BIGQUERY_MAX_ROWS. */
  limit?: number
}

interface BigqueryQueryResponse {
  jobComplete?: boolean
  jobReference?: { jobId?: string; location?: string }
  schema?: { fields?: BigqueryField[] }
  rows?: BigqueryRow[]
}

/** How long jobs.query waits synchronously before returning jobComplete=false. */
const QUERY_TIMEOUT_MS = 15_000
/** Bounded long-polling of an incomplete job (each poll waits server-side). */
const POLL_TIMEOUT_MS = 5_000
const POLL_MAX = 8

/** Mint (or reuse) a readonly-scoped access token for this service account. */
async function accessToken(sa: ServiceAccount): Promise<string> {
  const cached = getCachedBigqueryToken(sa.client_email)
  if (cached) return cached
  const res = (await $fetch<unknown>(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: signBigqueryJwt(sa)
    }).toString()
  })) as { access_token?: string }
  if (!res?.access_token) throw createError({ statusCode: 502, statusMessage: 'Google returned no access token' })
  setCachedBigqueryToken(sa.client_email, res.access_token)
  return res.access_token
}

export default defineEventHandler(async (event) => {
  const body = await readBody<BigqueryProxyBody>(event)
  const projectId = (body?.projectId ?? '').trim()
  const dataset = (body?.dataset ?? '').trim()
  const sql = (body?.sql ?? '').trim()

  if (!projectId) throw createError({ statusCode: 400, statusMessage: 'BigQuery project ID is required' })
  if (!sql) throw createError({ statusCode: 400, statusMessage: 'A SQL query is required' })
  if (!isReadOnlyBigquerySql(sql)) {
    throw createError({ statusCode: 400, statusMessage: 'Only read-only queries are allowed (SELECT, WITH)' })
  }

  let sa: ServiceAccount
  try {
    sa = parseServiceAccount(body?.serviceAccountJson ?? '')
  } catch (err) {
    throw createError({ statusCode: 400, statusMessage: (err as Error).message })
  }

  const maxRows = Math.min(Math.max(Math.floor(body?.limit ?? BIGQUERY_MAX_ROWS) || BIGQUERY_MAX_ROWS, 1), BIGQUERY_MAX_ROWS)
  const base = `https://bigquery.googleapis.com/bigquery/v2/projects/${encodeURIComponent(projectId)}`

  try {
    const token = await accessToken(sa)
    const headers = { Authorization: `Bearer ${token}` }

    let res = (await $fetch<unknown>(`${base}/queries`, {
      method: 'POST',
      headers,
      body: {
        query: sql,
        useLegacySql: false,
        maxResults: maxRows,
        timeoutMs: QUERY_TIMEOUT_MS,
        ...(dataset ? { defaultDataset: { projectId, datasetId: dataset } } : {})
      }
    })) as BigqueryQueryResponse

    // A slow job comes back jobComplete=false with a jobReference; poll
    // getQueryResults, which long-polls server-side up to timeoutMs per call.
    let polls = 0
    while (res?.jobComplete === false && res?.jobReference?.jobId && polls < POLL_MAX) {
      polls += 1
      const { jobId, location } = res.jobReference
      const qs = new URLSearchParams({ timeoutMs: String(POLL_TIMEOUT_MS), maxResults: String(maxRows) })
      if (location) qs.set('location', location)
      res = (await $fetch<unknown>(`${base}/queries/${encodeURIComponent(jobId!)}?${qs.toString()}`, {
        headers
      })) as BigqueryQueryResponse
    }
    if (res?.jobComplete === false) {
      throw createError({
        statusCode: 504,
        statusMessage: 'BigQuery job is still running — narrow the query or add a LIMIT and try again'
      })
    }

    return mapBigqueryResult(res?.schema?.fields, res?.rows, maxRows)
  } catch (err) {
    // Re-throw our own createError (the 502/504 above) untouched.
    const own = err as { statusMessage?: string }
    if (own?.statusMessage?.includes('still running') || own?.statusMessage?.includes('no access token')) throw err
    const { statusCode, statusMessage } = bigqueryError(err)
    throw createError({ statusCode, statusMessage })
  }
})
