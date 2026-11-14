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
import { serviceRoleClient } from './supabaseService'
import {
  BrowserbaseContextGoneError,
  createRemoteBrowserContext,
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

// ---- the two tables, typed locally ---------------------------------------------------
//
// Not in ~/types/database.types.ts yet; until the generator picks them up, this is the
// shape the routes rely on, and the only place that knows it.

export type SiteVerdict = 'blocked' | 'framable' | 'mixed'
export type BrowserKeyScope = 'platform' | 'own'

interface SiteRow {
  host: string
  verdict: SiteVerdict | null
  block: WebEmbedBlock | null
  needs_proxy: boolean
  checked_at: string | null
  updated_at: string
}

interface BrowserSessionRow {
  user_id: string
  widget_id: string
  scope: BrowserKeyScope
  context_id: string
  start_url: string | null
  last_url: string | null
  created_at: string
  updated_at: string
}

interface MemoryDatabase {
  public: {
    Tables: {
      web_embed_sites: {
        Row: SiteRow
        Insert: Partial<SiteRow> & { host: string }
        Update: Partial<SiteRow>
        Relationships: []
      }
      web_browser_sessions: {
        Row: BrowserSessionRow
        Insert: Partial<BrowserSessionRow> & Pick<BrowserSessionRow, 'user_id' | 'widget_id' | 'scope' | 'context_id'>
        Update: Partial<BrowserSessionRow>
        Relationships: []
      }
    }
    Views: Record<string, never>
    Functions: Record<string, never>
    Enums: Record<string, never>
    CompositeTypes: Record<string, never>
  }
}

type MemoryDb = SupabaseClient<MemoryDatabase>

function memoryDb(): MemoryDb | null {
  try {
    return serviceRoleClient() as unknown as MemoryDb
  } catch {
    return null
  }
}

/** Run a read; any failure (missing table, network, a test with no database) is null. */
async function softRead<T>(run: (db: MemoryDb) => Promise<{ data: T | null, error: unknown }>): Promise<T | null> {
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
    block: row.block ?? null,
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
        block: verdict === 'framable' ? null : result.block ?? previous?.block ?? null,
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
