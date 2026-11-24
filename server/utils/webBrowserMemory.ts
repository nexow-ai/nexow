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
import { DriveError, attachOwnedSession, openTab, readOwnedSession, samePage } from './webBrowserDriver'
import {
  BrowserbaseContextGoneError,
  browserbasePages,
  createRemoteBrowserContext,
  deleteRemoteBrowserContext,
  normalizeRemoteBrowserSessionId,
  normalizeWebEmbedUrl,
  releaseRemoteBrowser,
  remoteBrowserPage,
  safeError,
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
  lastUrl: string,
  lastTitle: string | null = null
): Promise<void> {
  if (!rememberableUrl(lastUrl)) return
  await softWrite((db) =>
    db.from('web_browser_sessions')
      .update({ last_url: lastUrl, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('widget_id', widgetId)
      .eq('scope', scope)
  )
  // Its own write: the title column is newer than the row (20261124100000), and a
  // deploy that outruns it must still remember the page.
  if (lastTitle) {
    await softWrite((db) =>
      db.from('web_browser_sessions')
        .update({ last_title: lastTitle })
        .eq('user_id', userId)
        .eq('widget_id', widgetId)
        .eq('scope', scope)
    )
  }
}

// ---- the history: list, reopen elsewhere, forget ----------------------------------------

/** One past (or present) cloud browser, as the client may see it — never its context. */
export interface BrowserHistoryEntry {
  widgetId: string
  /** The URL the widget was opened for; reopening it resumes at the last page. */
  startUrl: string | null
  lastUrl: string | null
  title: string | null
  createdAt: string
  updatedAt: string
}

/** How many entries the history shows. */
export const BROWSER_HISTORY_LIMIT = 30

export async function listBrowserMemory(userId: string, scope: BrowserKeyScope): Promise<BrowserHistoryEntry[]> {
  // `*` rather than a column list: a deploy ahead of the last_title migration still lists.
  const rows = await softRead((db) =>
    db.from('web_browser_sessions')
      .select('*')
      .eq('user_id', userId)
      .eq('scope', scope)
      .order('updated_at', { ascending: false })
      .limit(BROWSER_HISTORY_LIMIT)
  )
  return (rows ?? []).map((row) => ({
    widgetId: row.widget_id,
    startUrl: row.start_url ?? null,
    lastUrl: row.last_url ?? null,
    title: row.last_title ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  }))
}

/**
 * Hand a widget's browser — its context (the sign-ins) and last page — to another
 * widget: "Reopen" from the history turns an empty widget into that browser. Refuses
 * (false) when the target already has a browser of its own: that is someone's logins
 * too, and is never overwritten.
 */
export async function moveBrowserMemory(
  userId: string,
  scope: BrowserKeyScope,
  from: string,
  to: string
): Promise<boolean> {
  if (from === to || await readBrowserMemory(userId, to, scope)) return false
  const moved = await softRead((db) =>
    db.from('web_browser_sessions')
      .update({ widget_id: to, updated_at: new Date().toISOString() })
      .eq('user_id', userId)
      .eq('widget_id', from)
      .eq('scope', scope)
      .select('widget_id')
  )
  return !!moved?.length
}

/**
 * Take a browser out of the history. Its context — the sign-ins — is deleted at
 * Browserbase too, unless another of the user's widgets still runs in it (a tab
 * opened from it). True when the entry is gone.
 */
export async function forgetBrowserMemory(
  userId: string,
  scope: BrowserKeyScope,
  widgetId: string,
  apiKey: string
): Promise<boolean> {
  const memory = await readBrowserMemory(userId, widgetId, scope)
  if (!memory) return false
  const deleted = await softRead((db) =>
    db.from('web_browser_sessions')
      .delete()
      .eq('user_id', userId)
      .eq('widget_id', widgetId)
      .eq('scope', scope)
      .select('widget_id')
  )
  if (!deleted?.length) return false
  const sharing = await softRead((db) =>
    db.from('web_browser_sessions')
      .select('widget_id')
      .eq('user_id', userId)
      .eq('context_id', memory.contextId)
      .limit(1)
  )
  // ponytail: a context nobody references any more but Browserbase refused to delete
  // stays at Browserbase (its row is already gone). A retry queue if that ever matters.
  if (sharing && !sharing.length && apiKey) await deleteRemoteBrowserContext(apiKey, memory.contextId)
  return true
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
/** Show a widget in a session that is already running — another widget's browser —
 *  instead of starting one: on the tab `pageId` names, or a new tab when there is none. */
export interface BrowserJoin {
  sessionId: string
  pageId?: string
}

/**
 * Attach to the caller's running session: the tab named, or a new tab at `navigateTo`.
 * Null when that session has ended — the caller opens a fresh one instead.
 */
async function joinRemoteBrowser(
  userId: string,
  url: URL,
  navigateTo: URL,
  config: RemoteBrowserConfig,
  join: BrowserJoin
): Promise<RememberedBrowserResult | null> {
  const apiKey = config.browserbaseApiKey ?? ''
  let rec: Record<string, unknown>
  try {
    ;({ rec } = await readOwnedSession(join.sessionId, config, userId))
  } catch (err) {
    if (err instanceof DriveError && err.statusCode === 410) return null
    throw err
  }
  const before = await browserbasePages(join.sessionId, apiKey)
  let page = join.pageId ? before.find((p) => p.id === join.pageId) : undefined
  let opened = false
  if (!page) {
    // No tab named, or it was closed: open one. Matched by handle when WebDriver names
    // tabs by page id, else as the one page that wasn't there before.
    const { wd } = await attachOwnedSession(join.sessionId, config, userId)
    const handle = await openTab(wd, navigateTo)
    const known = new Set(before.map((p) => p.id))
    const after = await browserbasePages(join.sessionId, apiKey)
    page = after.find((p) => samePage(handle, p.id)) ?? after.find((p) => !known.has(p.id))
    if (!page) throw safeError('The cloud browser did not open the tab')
    opened = true
  }
  return {
    url: url.toString(),
    viewerUrl: page.viewerUrl,
    provider: 'browserbase',
    sessionId: join.sessionId,
    pageId: page.id,
    ...(typeof rec.expiresAt === 'string' ? { expiresAt: rec.expiresAt } : {}),
    ...(opened && navigateTo.toString() !== url.toString() ? { resumed: true } : {})
  }
}

export async function startRememberedRemoteBrowser(input: {
  userId: string
  url: URL
  widgetId: string | null
  config: RemoteBrowserConfig
  ownKey: boolean
  /** The widget this one was opened from (a link's new tab): a widget with no browser
   *  of its own yet shares that one's context — its sign-ins. */
  parentWidgetId?: string | null
  join?: BrowserJoin | null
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
  if (!memory && input.widgetId && input.parentWidgetId && input.parentWidgetId !== input.widgetId) {
    const parent = await readBrowserMemory(input.userId, input.parentWidgetId, scope)
    if (parent) {
      contextId = parent.contextId
      await saveBrowserMemory(input.userId, input.widgetId, scope, { contextId, startUrl: url }, null)
    }
  }
  const resumeUrl = resumableUrl(memory, url)

  if (input.join) {
    const joined = await joinRemoteBrowser(input.userId, input.url, new URL(resumeUrl ?? url), input.config, input.join)
    if (joined) return joined
  }

  if (!contextId && input.widgetId) contextId = await createRemoteBrowserContext(input.config)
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
  /** Every widget the session showed, with its tab: each notes its own last page. */
  pages?: Array<{ widgetId: string, pageId: string }>
}): Promise<boolean> {
  const sessionId = normalizeRemoteBrowserSessionId(input.sessionId)
  const scope: BrowserKeyScope = input.ownKey ? 'own' : 'platform'
  if (input.pages?.length && input.config.browserbaseApiKey) {
    const live = await browserbasePages(sessionId, input.config.browserbaseApiKey).catch(() => [])
    for (const { widgetId, pageId } of input.pages) {
      const page = live.find((p) => p.id === pageId)
      if (page?.url) await saveLastUrl(input.userId, widgetId, scope, page.url, page.title)
    }
  } else if (input.widgetId) {
    const page = await remoteBrowserPage(sessionId, input.config)
    if (page) await saveLastUrl(input.userId, input.widgetId, input.ownKey ? 'own' : 'platform', page.url, page.title)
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
