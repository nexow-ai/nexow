// What an error report may say: the scrubber both halves run.
//
// The browser (app/perf/errors.ts) scrubs before anything is queued, and the server's allow-list
// (server/utils/errorSample.ts) runs the SAME functions again on whatever arrives, so a client
// that skipped the first pass (an old build, a hand-made request) still cannot get a raw message
// stored. docs/performance-telemetry.md ("Error reports") lists the patterns for users.
//
// No imports, on purpose: Nitro reaches this file from server/utils, so anything it imported
// would be dragged into the server program and bundle. Keep it a leaf of plain string functions.

/** Longest message stored, after scrubbing. */
export const MAX_MESSAGE_CHARS = 300
/** Longest frame list stored (newline-joined `file:line:col`). */
export const MAX_FRAMES_CHARS = 2048
/** Frames kept per report: the top of the stack is where the fault is. */
export const MAX_FRAMES = 12
/** Input past this is cut before any pattern runs, so a megabyte message cannot cost a megabyte of regex. */
const MAX_INPUT_CHARS = 4000

/** A frame as stored: a file basename (no directory, no query), a line and a column. */
export const FRAME_LINE = /^[\w.@+-]{1,80}:\d{1,7}:\d{1,7}$/

/** A quoted span that may stay: a property or API name, not content. */
const IDENTIFIER = /^[A-Za-z_$][\w$.-]{0,31}$/

/** Mixed letters and digits: what separates a token or address from an ordinary long word. */
function mixed(s: string): boolean {
  return /\d/.test(s) && /[A-Za-z]/.test(s)
}

/** A URL in a message keeps, at most, the basename of a script or stylesheet (`Ab12Cd34.js`): the
 *  host, the path and the query string never survive. Anything else is `<url>`. */
function urlReplacement(url: string): string {
  const path = url.split(/[?#]/)[0] ?? ''
  const base = path.split('/').pop() ?? ''
  return /^[\w.-]{1,80}\.(?:m?js|cjs|css|vue|wasm)$/.test(base) && !mixedSecretLike(base) ? base : '<url>'
}

/** A file name that is really a token (`eyJ….js`) is not kept as a file name. */
function mixedSecretLike(base: string): boolean {
  const stem = base.replace(/\.[a-z]+$/, '')
  return stem.length >= 24 && mixed(stem)
}

type Rule = readonly [RegExp, string | ((match: string, ...groups: string[]) => string)]

/** Applied in order: the specific shapes first, so a JWT is `<jwt>` rather than three generic runs. */
const RULES: readonly Rule[] = [
  // Control characters, C0 and C1 (NUL included: Postgres text cannot hold it, and the table's
  // check refuses any [[:cntrl:]]), and the Unicode line separators.
  [/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' '],
  // JSON Web Tokens (Supabase sessions among them).
  [/\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}(?:\.[A-Za-z0-9_-]*)?/g, '<jwt>'],
  // Scheme-only URLs that carry data (blob:, data:, javascript:) — before the generic URL rule,
  // which would otherwise keep the `blob:` prefix and judge the inner https URL alone.
  [/\b(?:blob|data|javascript|mailto|about|file):[^\s'"`<>()[\]{}]*/gi, '<url>'],
  [/\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s'"`<>()[\]{}]*/gi, (m) => urlReplacement(m)],
  // Host + path without a scheme (`api.example.com/v1/orders`).
  [/\b(?:[a-z0-9-]+\.)+[a-z]{2,}(?::\d+)?\/[^\s'"`<>()[\]{}]*/gi, '<url>'],
  // A query string left on a bare path.
  [/\?[^\s'"`<>]*=[^\s'"`<>]*/g, '?<query>'],
  [/&[\w.-]+=[^\s'"`<>&]*/g, ''],
  // Email addresses.
  [/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, '<email>'],
  // Authorization schemes and `key=value` / `"key": "value"` secrets.
  [/\b(Bearer|Basic|Token|Digest)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '$1 <redacted>'],
  [
    /\b(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|id[_-]?token|token|secret|client[_-]?secret|password|passwd|passphrase|authorization|private[_-]?key|signature|mnemonic|seed[_-]?phrase)(["']?\s*[:=]\s*["']?)[^\s"',;&})\]]+/gi,
    '$1$2<redacted>'
  ],
  // Provider key prefixes: Anthropic/OpenAI `sk-…`, Stripe `sk_/pk_/rk_…`, Slack, GitHub, GitLab,
  // AWS, Google, Shopify, webhook secrets.
  [/\b(?:sk|pk|rk)[-_][A-Za-z0-9][A-Za-z0-9_-]{5,}/g, '<key>'],
  [/\b(?:xox[abposr]|gh[pousr]_|github_pat_|glpat-|AIza|shpat_|whsec_)[A-Za-z0-9_-]{8,}/g, '<key>'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, '<key>'],
  // Identifiers that point at a person's data.
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<uuid>'],
  [/\b0x[0-9a-fA-F]{40}\b/g, '<address>'], // Ethereum address
  [/\b0x[0-9a-fA-F]{8,}\b/g, '<hex>'], // transaction hashes and other 0x blobs
  [/\b[0-9a-fA-F]{16,}\b/g, '<hex>'],
  // Solana addresses / signatures (base58, 32-88 chars). A real one almost always mixes digits and
  // letters; a long camelCase word does not, and is left alone.
  [/\b[1-9A-HJ-NP-Za-km-z]{32,88}\b/g, (m) => (mixed(m) ? '<address>' : m)],
  // Any other long base64/base64url run with digits and letters in it: keys, signatures, ids.
  [/[A-Za-z0-9+/_-]{24,}={0,2}/g, (m) => (mixed(m) ? '<redacted>' : m)],
  // Network addresses.
  [/\b(?:\d{1,3}\.){3}\d{1,3}\b/g, '<ip>'],
  [/\b(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}\b/gi, '<ip>'],
  // Home directories name the user.
  [/(?:\/home\/|\/Users\/|[A-Za-z]:\\Users\\)[^\s/\\]+/g, '<home>'],
  // Long numbers: account, order and phone numbers, amounts, timestamps.
  [/\d{5,}/g, '<n>'],
  // Quoted text is where content leaks in (`JSON.parse` quotes the body it choked on). A short
  // identifier-like quote — a property name, `"map"` — stays; anything else is elided.
  [/"([^"]*)"/g, (m, inner: string) => (IDENTIFIER.test(inner) ? m : '"…"')],
  [/`([^`]*)`/g, (m, inner: string) => (IDENTIFIER.test(inner) ? m : '`…`')],
  [/'([^']{41,})'/g, '\'…\'']
]

/** A quote left open (the message was cut inside it) hides everything after it. Pairs were matched
 *  left to right, so the one left over is the last. */
function closeOpenQuote(s: string): string {
  for (const q of ['"', '`']) {
    if ((s.split(q).length - 1) % 2 === 0) continue
    const at = s.lastIndexOf(q)
    const rest = s.slice(at + 1).trim()
    if (rest && !IDENTIFIER.test(rest)) return `${s.slice(0, at)}${q}…`
  }
  return s
}

/** Cut to `max` UTF-16 units without leaving half a surrogate pair behind. */
function cut(s: string, max: number): string {
  if (s.length <= max) return s
  let end = max
  const code = s.charCodeAt(end - 1)
  if (code >= 0xd800 && code <= 0xdbff) end -= 1
  return s.slice(0, end)
}

/** The stored form of an error message: every pattern above removed, whitespace collapsed,
 *  at most MAX_MESSAGE_CHARS. Returns '' for something that is not a string. */
export function scrubMessage(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  let s = cut(raw, MAX_INPUT_CHARS)
  for (const [re, to] of RULES) s = s.replace(re, to as (m: string, ...g: string[]) => string)
  s = closeOpenQuote(s).replace(/\s+/g, ' ').trim()
  return cut(s, MAX_MESSAGE_CHARS).trim()
}

/** `at fn (URL:1:2)` (V8) and `fn@URL:1:2` (SpiderMonkey, JavaScriptCore): the location at the end. */
const FRAME_LOCATION = /([^\s(@]+):(\d{1,7}):(\d{1,7})\)?$/

/**
 * The frames worth keeping from a stack, as `file:line:col`.
 *
 * Browser (`origin` given): only frames whose URL starts with the app's own origin. A widget runs
 * in an opaque-origin sandbox (`about:srcdoc`, `blob:` modules), an extension on its own scheme,
 * a third-party script on its own host — all of those are dropped, and the URL is checked as a
 * string prefix, never parsed, because `new URL('blob:https://app/…').origin` IS the app origin.
 *
 * Server (`origin` null): frames outside `node_modules` and the runtime's own internals.
 *
 * Either way only the basename survives: no host, no directory, no query string.
 */
export function stackFrames(stack: unknown, origin: string | null): string[] {
  if (typeof stack !== 'string' || !stack) return []
  const out: string[] = []
  for (const rawLine of cut(stack, MAX_INPUT_CHARS * 4).split('\n')) {
    if (out.length >= MAX_FRAMES) break
    const m = FRAME_LOCATION.exec(rawLine.trim())
    if (!m) continue
    const url = m[1]!
    let path: string
    if (origin !== null) {
      if (!origin || !url.startsWith(`${origin}/`)) continue
      path = url.slice(origin.length)
    } else {
      if (/node_modules|^node:|^internal[/:]|^native$/.test(url)) continue
      path = url
    }
    const base = (path.split(/[?#]/)[0] ?? '').split(/[/\\]/).pop() ?? ''
    const frame = `${base}:${m[2]}:${m[3]}`
    if (FRAME_LINE.test(frame) && !mixedSecretLike(base)) out.push(frame)
  }
  return out
}

/** Frames as stored: well-formed lines only (anything else is dropped, not repaired), at most
 *  MAX_FRAMES of them and MAX_FRAMES_CHARS in all. The server's half of `stackFrames`. */
export function cleanFrames(raw: unknown): string {
  if (typeof raw !== 'string' || !raw) return ''
  const kept: string[] = []
  let size = 0
  for (const line of cut(raw, MAX_FRAMES_CHARS * 2).split('\n')) {
    const f = line.trim()
    if (!FRAME_LINE.test(f)) continue
    const base = f.split(':')[0] ?? ''
    if (mixedSecretLike(base)) continue
    const add = f.length + (kept.length ? 1 : 0)
    if (kept.length >= MAX_FRAMES || size + add > MAX_FRAMES_CHARS) break
    kept.push(f)
    size += add
  }
  return kept.join('\n')
}

/** 32-bit FNV-1a, from a given seed. */
function fnv1a(s: string, seed: number): number {
  let h = seed >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return h >>> 0
}

/**
 * The fingerprint that groups reports of one fault: the kind, the scrubbed message with its
 * numbers flattened (so "index 3" and "index 4" group), and the top three frames. 16 hex chars.
 * Derived, never trusted: the server recomputes it from what it stores.
 */
export function errorFingerprint(kind: string, message: string, frames: string): string {
  const top = frames ? frames.split('\n').slice(0, 3).join('\n') : ''
  const key = `${kind}\n${message.replace(/\d+/g, '0')}\n${top}`
  return fnv1a(key, 0x811c9dc5).toString(16).padStart(8, '0') + fnv1a(key, 0x5bd1e995).toString(16).padStart(8, '0')
}
