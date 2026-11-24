// Drive a widget's cloud browser: navigate, go back / forward, read the page, click, type,
// scroll, take a screenshot. This is what lets the Copilot (and Kwami by voice) USE a web
// widget instead of only opening it.
//
// It talks WebDriver to the Browserbase session the widget already has open — the same
// protocol and credentials server/utils/webEmbeds.ts uses to start the page — so nothing
// new is exposed to the page, and the user watches every step in the live view.
//
// Safety, in the order a request meets it:
//   1. OWNERSHIP. A session is only driven for the account it was opened for: the session
//      carries `userMetadata.nexowOwner` (set when it is created, from the signed-in user)
//      and this refuses any other. A session id is not a secret.
//   2. URL gate. `navigate` goes through the same https-only / no-private-host check as
//      opening a widget (normalizeWebEmbedUrl).
//   3. CONSEQUENTIAL ACTS NEED A YES. Clicking a button that reads like buy / pay / send /
//      delete / sign in, any button inside a form, and typing with submit are refused with
//      `needsConfirm` until the caller (the user's own tab, after the user approved) sends
//      `confirmed: true`. The check runs INSIDE the page script, on the element actually
//      about to be clicked, so a model cannot talk its way around it.
//   4. Password fields are never typed into: the user types those themselves.
//   5. Everything read from the page is data, capped, and returned as plain text for the
//      caller to wrap as untrusted.
//
// Known limit: a Browserbase session has one browser, so a fresh WebDriver session on it
// attaches to the page already open. The handle is cached per session within this
// isolate and recreated when the provider says it is gone.

import {
  BROWSERBASE_OWNER_KEY,
  BROWSERBASE_TIMEOUT_MS,
  appendUrlPath,
  assertOkJson,
  browserbaseApiUrl,
  normalizeWebEmbedUrl,
  openWebDriver,
  optionalString,
  parseBrowserbaseSession,
  readJson,
  safeError,
  timeoutSignal,
  type RemoteBrowserConfig,
  type WebDriverHandle
} from './webEmbeds'

export const DRIVE_OPS = ['status', 'navigate', 'back', 'forward', 'reload', 'read', 'click', 'type', 'scroll', 'screenshot'] as const
export type DriveOp = (typeof DRIVE_OPS)[number]

export interface DriveAction {
  op: DriveOp
  url?: string
  /** click / type: the element number from the last `read`. */
  index?: number
  text?: string
  submit?: boolean
  /** scroll: "down" | "up" | "top" | "bottom". */
  dir?: string
  /** Set ONLY by the user's tab after the user approved a consequential act. */
  confirmed?: boolean
}

export interface DriveElement {
  i: number
  tag: string
  type: string
  role: string
  label: string
  href: string
}

export interface DriveResult {
  url: string
  title: string
  /** Visible text of the page (capped). `read` only. */
  text?: string
  elements?: DriveElement[]
  /** PNG, base64. `screenshot` only. */
  screenshot?: string
  /** Set instead of acting: this needs the user's yes first. */
  needsConfirm?: { label: string, kind: string }
  note?: string
}

export class DriveError extends Error {
  constructor(message: string, readonly statusCode = 400) {
    super(message)
    this.name = 'DriveError'
  }
}

const READ_TEXT_MAX = 6000
const READ_ELEMENTS_MAX = 45
const TYPE_TEXT_MAX = 2000
const SETTLE_MS = 1200
const SESSION_ID_RE = /^[A-Za-z0-9_-]{8,128}$/

// ───────────────────────────── page scripts ──────────────────────────────
// Run through WebDriver execute/sync: `arguments[n]` are the args array, and the return
// value is serialised back. Plain ES5 — it runs in whatever page the browser is on.

/** Number the interactive elements in view (data-nx) and read the page. */
export const READ_SCRIPT = `
var maxEls = arguments[0], maxText = arguments[1];
var stale = document.querySelectorAll('[data-nx]');
for (var s = 0; s < stale.length; s++) stale[s].removeAttribute('data-nx');
var sel = 'a[href],button,input:not([type=hidden]),textarea,select,[role=button],[role=link],[role=tab],[role=menuitem],[onclick]';
var nodes = document.querySelectorAll(sel), els = [];
var vh = window.innerHeight || 800;
for (var k = 0; k < nodes.length && els.length < maxEls; k++) {
  var el = nodes[k], r = el.getBoundingClientRect();
  if (r.width < 2 || r.height < 2 || r.bottom < -vh || r.top > vh * 3) continue;
  var st = window.getComputedStyle(el);
  if (st.visibility === 'hidden' || st.display === 'none') continue;
  var tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || '').toLowerCase();
  var label = (type === 'password' ? 'password field' : (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.title || el.alt || ''));
  label = String(label).replace(/\\s+/g, ' ').trim().slice(0, 80);
  el.setAttribute('data-nx', String(els.length));
  els.push({ i: els.length, tag: tag, type: type, role: el.getAttribute('role') || '', label: label, href: tag === 'a' ? String(el.href || '').slice(0, 140) : '' });
}
var text = String((document.body && document.body.innerText) || '').replace(/\\n{3,}/g, '\\n\\n');
return { url: String(location.href), title: String(document.title || ''), text: text.slice(0, maxText), elements: els };
`

/** Where the page is, cheaply (after an action). */
const STATUS_SCRIPT = `
var text = String((document.body && document.body.innerText) || '').replace(/\\s+/g, ' ').trim();
return { url: String(location.href), title: String(document.title || ''), text: text.slice(0, 500) };
`

/**
 * One act on a numbered element. args: [mode, index, text, submit, confirmed].
 * The consequential check lives HERE, on the real element, so it cannot be skipped.
 */
export const ACT_SCRIPT = `
var mode = arguments[0], idx = arguments[1], value = arguments[2], submit = arguments[3], confirmed = arguments[4];
var el = document.querySelector('[data-nx="' + idx + '"]');
if (!el) return { error: 'stale', message: 'That element is gone or the page changed — read the page again.' };
var tag = el.tagName.toLowerCase(), type = (el.getAttribute('type') || '').toLowerCase(), role = el.getAttribute('role') || '';
var label = String(el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.title || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
if (mode === 'type') {
  if (type === 'password') return { error: 'password', message: 'Passwords are never typed by the assistant — the user types them in the page.' };
  if (!(tag === 'input' || tag === 'textarea' || el.isContentEditable)) return { error: 'not_input', message: 'That element is not a text field.' };
}
var risky = /(buy|pay|purchase|order|checkout|subscribe|delete|remove|send|submit|confirm|sign ?in|sign ?up|log ?in|post|publish|transfer|withdraw|book|reserve|donate|accept|agree)/i;
var isButton = tag === 'button' || role === 'button' || (tag === 'input' && /^(submit|button|image|reset)$/.test(type));
var consequential = mode === 'click'
  ? (isButton && (!!el.closest('form') || risky.test(label) || type === 'submit'))
  : submit === true;
if (consequential && confirmed !== true) {
  return { needsConfirm: true, label: label || tag, kind: mode === 'type' ? 'submit' : 'button' };
}
el.scrollIntoView({ block: 'center', inline: 'center' });
if (mode === 'click') {
  el.click();
  return { ok: true };
}
el.focus();
if (el.isContentEditable) {
  el.textContent = value;
} else {
  var proto = tag === 'textarea' ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
  var setter = Object.getOwnPropertyDescriptor(proto, 'value');
  if (setter && setter.set) setter.set.call(el, value); else el.value = value;
}
el.dispatchEvent(new Event('input', { bubbles: true }));
el.dispatchEvent(new Event('change', { bubbles: true }));
if (submit === true) {
  if (el.form && el.form.requestSubmit) el.form.requestSubmit();
  else if (el.form) el.form.submit();
  else {
    var ev = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true };
    el.dispatchEvent(new KeyboardEvent('keydown', ev));
    el.dispatchEvent(new KeyboardEvent('keyup', ev));
  }
}
return { ok: true };
`

export const SCROLL_SCRIPT = `
var dir = arguments[0], h = window.innerHeight || 800;
var max = Math.max(0, (document.documentElement.scrollHeight || 0) - h);
var y = window.scrollY;
if (dir === 'top') y = 0; else if (dir === 'bottom') y = max; else if (dir === 'up') y = Math.max(0, y - h * 0.8); else y = Math.min(max, y + h * 0.8);
window.scrollTo(0, y);
return { y: Math.round(window.scrollY), max: Math.round(max) };
`

// ───────────────────────────── the session ──────────────────────────────

const handles = new Map<string, { wd: WebDriverHandle, at: number }>()
const HANDLE_TTL_MS = 10 * 60_000

export interface OwnedSession {
  sessionId: string
  wd: WebDriverHandle
}

/**
 * The session's WebDriver handle, after checking it is RUNNING and was opened for
 * `userId`. Retrieves the session with the API key (its seleniumRemoteUrl / signingKey
 * are not stored anywhere on our side).
 */
export async function attachOwnedSession(rawSessionId: unknown, config: RemoteBrowserConfig, userId: string): Promise<OwnedSession> {
  const { sessionId, rec } = await readOwnedSession(rawSessionId, config, userId)
  const cached = handles.get(sessionId)
  if (cached && Date.now() - cached.at < HANDLE_TTL_MS) return { sessionId, wd: cached.wd }
  let session
  try {
    session = parseBrowserbaseSession(rec)
  } catch {
    throw new DriveError('The cloud browser did not hand over a way to control it.', 502)
  }
  const wd = await openWebDriver(session)
  handles.set(sessionId, { wd, at: Date.now() })
  if (handles.size > 200) for (const [k, v] of handles) if (Date.now() - v.at > HANDLE_TTL_MS) handles.delete(k)
  return { sessionId, wd }
}

/**
 * The session's provider record, after checking it is RUNNING and was opened for
 * `userId` — the ownership check every route that acts on a session id runs first.
 */
export async function readOwnedSession(
  rawSessionId: unknown,
  config: RemoteBrowserConfig,
  userId: string
): Promise<{ sessionId: string, rec: Record<string, unknown> }> {
  const sessionId = typeof rawSessionId === 'string' ? rawSessionId.trim() : ''
  if (!SESSION_ID_RE.test(sessionId)) throw new DriveError('Invalid browser session id')
  const apiKey = optionalString(config.browserbaseApiKey)
  if (!apiKey) throw new DriveError('The cloud browser is not configured here', 503)

  const res = await fetch(browserbaseApiUrl(`/sessions/${encodeURIComponent(sessionId)}`), {
    method: 'GET',
    signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS),
    headers: { accept: 'application/json', 'x-bb-api-key': apiKey }
  })
  const data = await readJson(res)
  if (res.status === 404) throw new DriveError('That browser session has ended — open the page again.', 410)
  if (!res.ok) throw new DriveError(`The cloud browser could not be reached (HTTP ${res.status})`, 502)
  const rec = (data ?? {}) as Record<string, unknown>
  const owner = (rec.userMetadata as Record<string, unknown> | undefined)?.[BROWSERBASE_OWNER_KEY]
  // Refuse a session that is not demonstrably the caller's — including one opened
  // before sessions were stamped (the user reopens the page and it is).
  if (!userId || owner !== userId) throw new DriveError('That browser session is not yours to drive.', 403)
  if (typeof rec.status === 'string' && rec.status !== 'RUNNING') throw new DriveError('That browser session has ended — open the page again.', 410)
  return { sessionId, rec }
}

export function forgetDriveHandle(sessionId: string): void {
  handles.delete(sessionId)
}

// ───────────────────────────── tabs ──────────────────────────────
//
// A session can hold several tabs — a link that opens a new one becomes a widget of its
// own, streaming that tab — and WebDriver acts on its CURRENT window, so every act on a
// tab first switches to it.

/** Whether a WebDriver window handle and a Browserbase page id name the same tab.
 *  chromedriver derives handles from the DevTools target id — bare in current builds,
 *  `CDwindow-`-prefixed in older ones — and Browserbase's page id is that target id. */
export function samePage(handle: string, pageId: string): boolean {
  const norm = (v: string) => v.replace(/^CDwindow-/i, '').toUpperCase()
  return !!handle && !!pageId && norm(handle) === norm(pageId)
}

/** Open `url` in a new tab of the session; returns the new window's handle. */
export async function openTab(wd: WebDriverHandle, url: URL): Promise<string> {
  const data = await wdPost(wd, '/window/new', { type: 'tab' }, 'New tab')
  const handle = (data as { value?: { handle?: unknown } } | null)?.value?.handle
  if (typeof handle !== 'string' || !handle) throw new DriveError('The cloud browser did not open a tab.', 502)
  await wdPost(wd, '/window', { handle }, 'Switch tab')
  await wdPost(wd, '/url', { url: url.toString() }, 'Navigation')
  return handle
}

/** Point WebDriver at the tab `pageId` names. */
export async function switchToPage(wd: WebDriverHandle, pageId: string): Promise<void> {
  const res = await fetch(path(wd, '/window/handles'), { method: 'GET', signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS), headers: wd.headers })
  const handles = ((await assertOkJson(res, 'Tabs')) as { value?: unknown } | null)?.value
  const handle = Array.isArray(handles) ? handles.find((h): h is string => typeof h === 'string' && samePage(h, pageId)) : undefined
  // ponytail: assumes handle ≙ page id (samePage). If Browserbase's WebDriver ever names
  // tabs differently, match by URL through /debug instead.
  if (!handle) throw new DriveError('That tab is no longer open in the cloud browser.', 409)
  await wdPost(wd, '/window', { handle }, 'Switch tab')
}

// ───────────────────────────── commands ──────────────────────────────

function path(wd: WebDriverHandle, rest: string): string {
  return appendUrlPath(wd.base, `/session/${encodeURIComponent(wd.id)}${rest}`)
}

async function wdPost(wd: WebDriverHandle, rest: string, body: unknown, label: string): Promise<unknown> {
  const res = await fetch(path(wd, rest), { method: 'POST', signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS), headers: wd.headers, body: JSON.stringify(body) })
  return assertOkJson(res, label)
}

async function execute<T>(wd: WebDriverHandle, script: string, args: unknown[]): Promise<T> {
  const data = await wdPost(wd, '/execute/sync', { script, args }, 'Page script')
  return (data as { value?: T } | null)?.value as T
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function capText(s: unknown, max: number): string {
  return typeof s === 'string' ? s.slice(0, max) : ''
}

function cleanElements(v: unknown): DriveElement[] {
  if (!Array.isArray(v)) return []
  return v.slice(0, READ_ELEMENTS_MAX).map((e, n) => {
    const o = (e ?? {}) as Record<string, unknown>
    return { i: Number.isInteger(o.i) ? Number(o.i) : n, tag: capText(o.tag, 20), type: capText(o.type, 20), role: capText(o.role, 20), label: capText(o.label, 80), href: capText(o.href, 140) }
  })
}

async function where(wd: WebDriverHandle): Promise<{ url: string, title: string, text: string }> {
  const v = await execute<{ url?: string, title?: string, text?: string }>(wd, STATUS_SCRIPT, [])
  return { url: capText(v?.url, 500), title: capText(v?.title, 200), text: capText(v?.text, 500) }
}

/** Run one action on an attached session. */
export async function runDriveAction(wd: WebDriverHandle, action: DriveAction): Promise<DriveResult> {
  switch (action.op) {
    case 'status': {
      const w = await where(wd)
      return { url: w.url, title: w.title }
    }
    case 'navigate': {
      // The same gate as opening a widget: https, public host, no credentials.
      let url: URL
      try { url = normalizeWebEmbedUrl(action.url) } catch (err) { throw new DriveError(err instanceof Error ? err.message : 'That URL cannot be opened') }
      await wdPost(wd, '/url', { url: url.toString() }, 'Navigation')
      await sleep(SETTLE_MS)
      const w = await where(wd)
      return { url: w.url, title: w.title, text: w.text }
    }
    case 'back':
    case 'forward':
    case 'reload': {
      await wdPost(wd, action.op === 'reload' ? '/refresh' : `/${action.op}`, {}, `Browser ${action.op}`)
      await sleep(SETTLE_MS)
      const w = await where(wd)
      return { url: w.url, title: w.title, text: w.text }
    }
    case 'read': {
      const v = await execute<{ url?: string, title?: string, text?: string, elements?: unknown }>(wd, READ_SCRIPT, [READ_ELEMENTS_MAX, READ_TEXT_MAX])
      return { url: capText(v?.url, 500), title: capText(v?.title, 200), text: capText(v?.text, READ_TEXT_MAX), elements: cleanElements(v?.elements) }
    }
    case 'click':
    case 'type': {
      if (!Number.isInteger(action.index) || (action.index as number) < 0) throw new DriveError(`${action.op} needs index: the element number from read.`)
      const text = action.op === 'type' ? (action.text ?? '').slice(0, TYPE_TEXT_MAX) : ''
      if (action.op === 'type' && typeof action.text !== 'string') throw new DriveError('type needs text.')
      const r = await execute<{ ok?: boolean, error?: string, message?: string, needsConfirm?: boolean, label?: string, kind?: string }>(
        wd, ACT_SCRIPT, [action.op, action.index, text, action.submit === true, action.confirmed === true]
      )
      if (r?.needsConfirm) {
        const w = await where(wd)
        return { url: w.url, title: w.title, needsConfirm: { label: capText(r.label, 80), kind: capText(r.kind, 20) } }
      }
      if (r?.error) throw new DriveError(r.message || 'The page refused that action.', r.error === 'stale' ? 409 : 422)
      await sleep(SETTLE_MS)
      const w = await where(wd)
      return { url: w.url, title: w.title, text: w.text }
    }
    case 'scroll': {
      const dir = ['up', 'down', 'top', 'bottom'].includes(action.dir ?? '') ? action.dir! : 'down'
      const r = await execute<{ y?: number, max?: number }>(wd, SCROLL_SCRIPT, [dir])
      const w = await where(wd)
      return { url: w.url, title: w.title, note: `Scrolled to ${r?.y ?? 0} of ${r?.max ?? 0} px.` }
    }
    case 'screenshot': {
      const res = await fetch(path(wd, '/screenshot'), { method: 'GET', signal: timeoutSignal(BROWSERBASE_TIMEOUT_MS), headers: wd.headers })
      const data = (await assertOkJson(res, 'Screenshot')) as { value?: unknown } | null
      const png = typeof data?.value === 'string' ? data.value : ''
      if (!png) throw safeError('The browser returned no screenshot')
      const w = await where(wd)
      return { url: w.url, title: w.title, screenshot: png }
    }
  }
  throw new DriveError(`Unknown op. Ops: ${DRIVE_OPS.join(', ')}.`)
}
