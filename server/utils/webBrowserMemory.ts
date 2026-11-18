// What the web-embed routes remember between requests (migration 0214).
//
// Two kinds of memory, and they belong to different people:
//
//   * `web_embed_sites` is SHARED — one row per host, learned from every account's
//     checks. "This site refuses to be framed" and "this site turns plain cloud
//     browsers away" are facts about the site, so the first widget anyone points at
//     it teaches every widget after it to start in the cloud browser (and on the
//     residential proxy) straight away instead of failing its way there. It holds
//     hosts and verdicts only — never who asked.
//
//   * `web_browser_sessions` is PRIVATE — one row per (account, widget, key scope):
//     the Browserbase context that holds the widget's cookies, logins and storage,
//     and the page it was last on. A context id is a key to someone's signed-in
//     sessions, so it lives here and never in the widget: not in its code, not in its
//     ctx.state, not in anything a publish, install or collaboration session copies.
//
// Both are service-role only (RLS on, no policies) and both are FAIL-SOFT: deploys
// ship before migrations, so a missing table — or any database error — reads as "no
// memory" and a write is dropped. The browser still opens; it just doesn't remember.

import type { SupabaseClient } from '@supabase/supabase-js'
import type { H3Event } from 'h3'
import type { Database, Json } from '~/types/database.types'
import { serviceRoleClient } from './supabaseService'
import {
  BrowserbaseContextGoneError,
  createRemoteBrowserContext,
  deleteRemoteBrowserContext,
  normalizeRemoteBrowserSessionId,
  normalizeWebEmbedUrl,
  releaseRemoteBrowser,
  remoteBrowserPageUrl,
  startRemoteBrowserEmbed,
  usesBrowserbase,
  type RemoteBrowserConfig,
  type WebEmbedBlock,
  type WebEmbedCheckResult,
  type WebEmbedRemoteBrowserResult
} from './webEmbeds'

export type SiteVerdict = 'blocked' | 'framable' | 'mixed'
export type BrowserKeyScope = 'platform' | 'own'

type MemoryDb = SupabaseClient<Database>

function memoryDb(): MemoryDb | null {
  try {
    return serviceRoleClient()
  } catch {
    return null
  }
}

/** Run a read; any failure (missing table, network, a test with no database) is null. */
async function softRead<R extends { data: unknown, error: unknown }>(
  run: (db: MemoryDb) => PromiseLike<R>
): Promise<R['data'] | null> {
  const db = memoryDb()
  if (!db) return null
  try {
    const { data, error } = await run(db)
    return error ? null : data
  } catch {
    return null
  }
}

/** Run a write; any failure is dropped. Memory is an optimisation, never a gate. */
async function softWrite(run: (db: MemoryDb) => PromiseLike<{ error: unknown }>): Promise<void> {
  const db = memoryDb()
  if (!db) return
  try {
    await run(db)
  } catch {
    // See softRead.
  }
}

/** A frame-policy block, as the jsonb column holds it. */
function blockJson(block: WebEmbedBlock | null | undefined): Json | null {
  return block ? (block as unknown as Json) : null
}

// ---- the shared site list ------------------------------------------------------------

export interface SitePolicy {
  verdict: SiteVerdict | null
  block: WebEmbedBlock | null
  needsProxy: boolean
  checkedAt: number | null
}

/** A cached "blocked" answers `check` for this long without asking the site. */
export const SITE_BLOCK_TTL_MS = 7 * 24 * 60 * 60 * 1000
/** …and is quietly re-verified in the background once it is older than this. */
export const SITE_RECHECK_AFTER_MS = 24 * 60 * 60 * 1000

export function siteHost(url: URL | string): string {
  return (typeof url === 'string' ? new URL(url) : url).hostname.toLowerCase()
}

export async function readSitePolicy(host: string): Promise<SitePolicy | null> {
  const row = await softRead((db) =>
    db.from('web_embed_sites').select('verdict, block, needs_proxy, checked_at').eq('host', host).maybeSingle()
  )
  if (!row) return null
  const checkedAt = row.checked_at ? Date.parse(row.checked_at) : Number.NaN
  return {
    verdict: row.verdict ?? null,
    block: (row.block as unknown as WebEmbedBlock | null) ?? null,
    needsProxy: row.needs_proxy === true,
    checkedAt: Number.isFinite(checkedAt) ? checkedAt : null
  }
}

/**
 * A block that holds against EVERY embedding origin — so a verdict learned on one
 * deployment (dev, stg, prod share one database) is true on all of them. A policy
 * that names the origins it allows is about whoever asked, and is not shared as
 * "blocked".
 */
export function isUniversalBlock(block: WebEmbedBlock | undefined | null): boolean {
  if (!block) return false
  const value = (block.headerValue ?? '').trim()
  if (block.reason === 'x-frame-options') {
    const upper = value.toUpperCase()
    return upper === 'DENY' || upper === 'SAMEORIGIN'
  }
  if (block.reason === 'frame-ancestors') {
    const sources = value.replace(/^frame-ancestors\s*/i, '').split(/\s+/).filter(Boolean)
    return sources.every((source) => source === "'none'" || source === "'self'")
  }
  return false
}

/**
 * What a fresh check says about the host, given what was known before.
 *
 * A host is `blocked` only while every check of it agrees. One framable page of a
 * host on record as blocked (`/maps/embed` on a host whose `/maps` refuses) makes it
 * `mixed`, and a mixed host is always checked live — so the list can make a widget
 * start in the cloud browser sooner, but never keep a framable page out of its iframe
 * for long. Fetch errors teach nothing and return null.
 */
export function nextSiteVerdict(result: WebEmbedCheckResult, previous: SiteVerdict | null): SiteVerdict | null {
  if (result.block?.reason === 'fetch-error') return null
  if (result.embeddable) return previous === 'blocked' || previous === 'mixed' ? 'mixed' : 'framable'
  if (!isUniversalBlock(result.block)) return 'mixed'
  return previous === 'framable' || previous === 'mixed' ? 'mixed' : 'blocked'
}

export async function recordSiteCheck(
  host: string,
  result: WebEmbedCheckResult,
  previous: SitePolicy | null
): Promise<SiteVerdict | null> {
  const verdict = nextSiteVerdict(result, previous?.verdict ?? null)
  if (!verdict) return previous?.verdict ?? null
  const now = new Date().toISOString()
  await softWrite((db) =>
    db.from('web_embed_sites').upsert(
      {
        host,
        verdict,
        block: verdict === 'framable' ? null : blockJson(result.block ?? previous?.block),
        checked_at: now,
        updated_at: now
      },
      { onConflict: 'host' }
    )
  )
  return verdict
}

/** Remember that `host` turned a plain cloud browser away, so the next session — any
 *  account's — starts on the residential proxy. */
export async function markNeedsProxy(host: string): Promise<void> {
  await softWrite((db) =>
    db.from('web_embed_sites').upsert(
      { host, needs_proxy: true, updated_at: new Date().toISOString() },
      { onConflict: 'host' }
    )
  )
}

// ---- per-widget browser memory -------------------------------------------------------

export interface BrowserMemory {
  contextId: string
  startUrl: string | null
  lastUrl: string | null
}

const WIDGET_KEY_RE = /^[A-Za-z0-9_:.-]{1,128}$/
/** The column limit (0214); a longer URL is simply not remembered. */
const MAX_REMEMBERED_URL = 4096

function rememberableUrl(url: string | null | undefined): string | null {
  return url && url.length <= MAX_REMEMBERED_URL ? url : null
}

/** The widget id a request names, or null. Anything that isn't an id means "no
 *  memory", never an error — the browser opens either way. */
export function normalizeWidgetKey(raw: unknown): string | null {
  const key = typeof raw === 'string' ? raw.trim() : ''
  return WIDGET_KEY_RE.test(key) ? key : null
}

export async function readBrowserMemory(
  userId: string,
  widgetId: string,
  scope: BrowserKeyScope
): Promise<BrowserMemory | null> {
  const row = await softRead((db) =>
    db.from('web_browser_sessions')
      .select('context_id, start_url, last_url')
      .eq('user_id', userId)
      .eq('widget_id', widgetId)
      .eq('scope', scope)
      .maybeSingle()
  )
  if (!row?.context_id) return null
  return { contextId: row.context_id, startUrl: row.start_url ?? null, lastUrl: row.last_url ?? null }
}

/** Remember the widget's context and the URL it was opened for. Pointing the widget
 *  somewhere new keeps the context (the logins) but forgets the old last page. */
export async function saveBrowserMemory(
  userId: string,
  widgetId: string,
  scope: BrowserKeyScope,
  memory: { contextId: string, startUrl: string },
  previous: BrowserMemory | null
): Promise<void> {
  const startUrl = rememberableUrl(memory.startUrl)
  const sameStart = !!startUrl && previous?.startUrl === startUrl
  await softWrite((db) =>
    db.from('web_browser_sessions').upsert(
      {
        user_id: userId,
        widget_id: widgetId,
        scope,
        context_id: memory.contextId,
        start_url: startUrl,
        last_url: sameStart ? previous?.lastUrl ?? null : null,
        updated_at: new Date().toISOString()
      },
      { onConflict: 'user_id,widget_id,scope' }
    )
  )
}

export async function saveLastUrl(
  userId: string,
  widgetId: string,
  scope: BrowserKeyScope,
  lastUrl: string
): Promise<void> {
  if (!rememberableUrl(lastUrl)) return
  await softWrite((db) =>
    db.from('web_browser_sessions')
      .update({ last_url: lastUrl, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('widget_id', widgetId)
      .eq('scope', scope)
  )
}

// ---- the two flows the routes run ------------------------------------------------------

export interface RememberedBrowserResult extends WebEmbedRemoteBrowserResult {
  /** True when the session opened on the page the widget was last on. */
  resumed?: boolean
}

function resumableUrl(memory: BrowserMemory | null, url: string): string | null {
  if (!memory?.lastUrl || memory.startUrl !== url || memory.lastUrl === url) return null
  try {
    return normalizeWebEmbedUrl(memory.lastUrl).toString()
  } catch {
    return null
  }
}

/**
 * Open a cloud browser for one widget, with everything the routes remember applied:
 * the widget's own context (its logins), the page it was last on, and whether the
 * site is known to need the residential proxy. Then write back what was learned.
 *
 * `widgetId` null (a surface with no real widget) opens a plain, forgetful session.
 * The self-hosted agent provider has no contexts or proxy, so it is passed through.
 */
export async function startRememberedRemoteBrowser(input: {
  userId: string
  url: URL
  widgetId: string | null
  config: RemoteBrowserConfig
  ownKey: boolean
}): Promise<RememberedBrowserResult> {
  const url = input.url.toString()
  // Stamp the session with its account so the drive route can tell whose it is.
  input = { ...input, config: { ...input.config, owner: input.userId } }
  if (!usesBrowserbase(input.config)) return await startRemoteBrowserEmbed(url, input.config)

  const host = siteHost(input.url)
  const scope: BrowserKeyScope = input.ownKey ? 'own' : 'platform'
  const [site, memory] = await Promise.all([
    readSitePolicy(host),
    input.widgetId ? readBrowserMemory(input.userId, input.widgetId, scope) : Promise.resolve(null)
  ])

  let contextId = memory?.contextId ?? null
  if (!contextId && input.widgetId) contextId = await createRemoteBrowserContext(input.config)
  const resumeUrl = resumableUrl(memory, url)
  const open = (context: string | null) => startRemoteBrowserEmbed(url, {
    ...input.config,
    ...(context ? { contextId: context } : {}),
    ...(site?.needsProxy ? { preferProxy: true } : {}),
    ...(resumeUrl ? { resumeUrl } : {})
  })

  let result: WebEmbedRemoteBrowserResult
  try {
    result = await open(contextId)
  } catch (err) {
    if (!(err instanceof BrowserbaseContextGoneError)) throw err
    // The saved context is gone (or belongs to another key). The logins went with it;
    // the page doesn't have to.
    contextId = await createRemoteBrowserContext(input.config)
    result = await open(contextId)
  }

  if (input.widgetId && contextId) {
    await saveBrowserMemory(input.userId, input.widgetId, scope, { contextId, startUrl: url }, memory)
  }
  if (result.proxied && !site?.needsProxy) await markNeedsProxy(host)
  return resumeUrl ? { ...result, resumed: true } : result
}

/**
 * Hand a session back, noting first which page it was on so the widget reopens
 * there. Best-effort end to end, like the release itself.
 */
export async function releaseRememberedRemoteBrowser(input: {
  userId: string
  sessionId: unknown
  widgetId: string | null
  config: RemoteBrowserConfig
  ownKey: boolean
}): Promise<boolean> {
  const sessionId = normalizeRemoteBrowserSessionId(input.sessionId)
  if (input.widgetId) {
    const page = await remoteBrowserPageUrl(sessionId, input.config)
    if (page) await saveLastUrl(input.userId, input.widgetId, input.ownKey ? 'own' : 'platform', page)
  }
  return await releaseRemoteBrowser(sessionId, input.config)
}

/** Run `work` after the response where the runtime allows it — Nitro puts a
 *  `waitUntil` on every event, backed by the Worker's own — otherwise inline, so
 *  the caller can await the returned promise. Never rejects. */
export function afterResponse(event: H3Event, work: () => Promise<unknown>): Promise<void> | undefined {
  const task = work().then(() => undefined, () => undefined)
  const waitUntil = (event as unknown as { waitUntil?: (p: Promise<unknown>) => void }).waitUntil
  if (typeof waitUntil === 'function') {
    try {
      waitUntil.call(event, task)
      return undefined
    } catch {
      // Fall through and let the caller await it instead.
    }
  }
  return task
}

// ---- forgetting the browsers of deleted widgets ---------------------------------------
//
// A widget's context outlives the widget unless something deletes it, and it holds that
// widget's sign-ins — so once the widget is really gone, its context goes too. Run daily
// from docs:purge.
//
// "Really gone" needs POSITIVE evidence: the widget's head in user_docs is a tombstone,
// and has been for a week (an undo, or a restore from the recycle bin under the same id,
// happens well inside that). A widget whose head is simply absent proves nothing — a
// privacy-mode account keeps its widgets on the device, never in user_docs — so it is
// left alone. Tombstones are purged after 30 days, so a daily run always sees them.

/** A tombstone has to be at least this old before the widget's browser is forgotten. */
export const FORGET_BROWSER_AFTER_MS = 7 * 24 * 60 * 60 * 1000
/** Rows looked at per run — the sweep catches up over a few nights if it ever must. */
const FORGET_BATCH = 200

export interface ForgetSummary {
  checked: number
  forgotten: number
  contextsDeleted: number
  /** Platform contexts Browserbase would not delete; their rows stay for tomorrow. */
  retried: number
  error?: string
}

interface SweepRow {
  user_id: string
  widget_id: string
  scope: BrowserKeyScope
  context_id: string
}

/** The platform Browserbase key, for a task with no request event: runtimeConfig, then
 *  the raw secret name (Workers populate process.env at this compatibility date). */
export function platformBrowserbaseKey(): string {
  let fromConfig = ''
  try {
    fromConfig = String((useRuntimeConfig() as unknown as { browserbaseApiKey?: string }).browserbaseApiKey ?? '')
  } catch {
    // No Nitro context (a plain node test).
  }
  return fromConfig.trim() || (process.env.BROWSERBASE_API_KEY ?? '').trim()
}

export async function forgetDeletedWidgetBrowsers(opts: {
  db?: MemoryDb | null
  apiKey?: string
  now?: number
  limit?: number
} = {}): Promise<ForgetSummary> {
  const summary: ForgetSummary = { checked: 0, forgotten: 0, contextsDeleted: 0, retried: 0 }
  const db = opts.db ?? memoryDb()
  if (!db) return { ...summary, error: 'no database' }
  const apiKey = opts.apiKey ?? platformBrowserbaseKey()
  const cutoff = new Date((opts.now ?? Date.now()) - FORGET_BROWSER_AFTER_MS).toISOString()
  try {
    const { data: rows, error } = await db.from('web_browser_sessions')
      .select('user_id, widget_id, scope, context_id')
      .lt('updated_at', cutoff)
      .order('updated_at', { ascending: true })
      .limit(opts.limit ?? FORGET_BATCH)
    if (error) throw new Error(error.message)
    const candidates: SweepRow[] = rows ?? []
    summary.checked = candidates.length

    const byUser = new Map<string, SweepRow[]>()
    for (const row of candidates) byUser.set(row.user_id, [...(byUser.get(row.user_id) ?? []), row])

    for (const [userId, userRows] of byUser) {
      const ids = [...new Set(userRows.map((r) => r.widget_id))]
      const { data: tombs, error: tombError } = await db.from('user_docs')
        .select('doc_id')
        .eq('user_id', userId)
        .eq('collection', 'widget')
        .eq('deleted', true)
        .lt('updated_at', cutoff)
        .in('doc_id', ids)
      if (tombError) throw new Error(tombError.message)
      const gone = new Set((tombs ?? []).map((t) => t.doc_id))

      for (const row of userRows) {
        if (!gone.has(row.widget_id)) continue
        // A platform context is ours to delete. One made with the user's own key lives in
        // their Browserbase project, which this task holds no key for — the row is
        // dropped, and the context is theirs to clear.
        if (row.scope === 'platform') {
          if (!apiKey || !await deleteRemoteBrowserContext(apiKey, row.context_id)) {
            summary.retried++
            continue
          }
          summary.contextsDeleted++
        }
        const { error: delError } = await db.from('web_browser_sessions')
          .delete()
          .eq('user_id', row.user_id)
          .eq('widget_id', row.widget_id)
          .eq('scope', row.scope)
        if (delError) throw new Error(delError.message)
        summary.forgotten++
      }
    }
  } catch (err) {
    summary.error = err instanceof Error ? err.message : String(err)
  }
  return summary
}

