// Static lint for the BACKEND half of an app widget — what the verifier runs over
// `app.json` + `backend/**` before a build turn is accepted, in the same spirit as
// lintWidgetCode for the frontend: every rule here is a thing that would otherwise fail
// only at deploy time (or silently at run time inside a Worker nobody is watching), named
// in words the model can act on.
//
// It is a static approximation. The deploy route runs the authoritative checks (upload
// validation, the prelude's `describe`); this lint exists so the common mistakes — a
// `fetch()` to an undeclared host, a `window` reference, a CDN import, a route declared
// but never written — are caught in the SAME turn that made them, where the repair is
// cheapest. Pure: no Nuxt, no DOM, no I/O.
//
// It also reads across the two halves, because that is where a widget breaks without
// any error: a frontend that calls a route the manifest never declared, or a backend
// whose handler takes its arguments in the wrong order. Those rules only ever look at
// literal names in real code (comments and string text are masked), since a false hit
// here costs a correct widget a whole repair round.

import { BACKEND_ENTRY, type WidgetFile } from '~/widgets/files'
import { importsOf, resolvePath } from '~/widgets/moduleGraph'
import { stripComments } from '~/connections/scanWidgetCode'
import { appManifestOf, isAppWidget, splitTree } from '~/widgets/apps/tree'
import { formatManifestIssues, validateBackendFiles, type AppManifest } from '~/widgets/apps/manifest'

/** The one bare specifier a backend may import: the processors library the prelude
 *  ships beside the user's modules. */
export const PROCESSORS_SPECIFIER = '@nexow/processors'

/** Browser-only globals that have no meaning in a Worker. `navigator` is deliberately
 *  absent: Workers expose a minimal `navigator.userAgent`, and flagging it would be noise. */
const BROWSER_GLOBALS = ['window', 'document', 'localStorage', 'sessionStorage', 'requestAnimationFrame', 'indexedDB'] as const

const BROWSER_GLOBAL_RE = new RegExp(`(^|[^.\\w$])(${BROWSER_GLOBALS.join('|')})\\b`, 'm')

export interface BackendLintOptions {
  /** Per-file syntax check (the frontend lint's `moduleSyntaxError`); injected so this
   *  module stays free of the prompt module's import graph. */
  syntaxError?: (code: string) => string | null
}

/** Hostnames named in literal `ctx.http('https://host/…')` calls. Only literal first
 *  arguments count — a computed URL is checked at run time by the prelude and the outbound
 *  Worker, which is the authority either way. */
export function literalHttpHosts(code: string): string[] {
  const hosts = new Set<string>()
  const re = /ctx\s*\.\s*http\s*\(\s*(['"`])(https?:\/\/[^'"`\s)]+)\1/g
  let m: RegExpExecArray | null
  while ((m = re.exec(code))) {
    try {
      hosts.add(new URL(m[2]!).hostname.toLowerCase())
    } catch {
      // Not a URL after all — the runtime refuses it with its own message.
    }
  }
  return [...hosts]
}

/**
 * Does the backend look like it defines a handler called `name` under `kind`?
 *
 * A heuristic on purpose: the authoritative answer is the prelude's `describe` at deploy.
 * This catches the shapes generated code reliably takes — `kind: { name(…) {…} }`,
 * `kind: { name: async (…) => … }`, and the shorthand `kind: { name }` over a handler
 * declared or imported elsewhere — and stays quiet on anything it cannot read, because a
 * false "missing handler" would send a correct backend through a repair round.
 */
export function mentionsHandler(code: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[\\s{,])['"]?${escaped}['"]?\\s*[:(]`, 'm').test(code)
    // Shorthand: `api: { quotes }` / `{ quotes, orders }`. Only a bare identifier can be one.
    || (/^[A-Za-z_$][\w$]*$/.test(name) && new RegExp(`[{,]\\s*${escaped}\\s*[,}]`).test(code))
}

/**
 * `code` with comments and string/template text blanked to spaces, same length, so a
 * regex can only match real code and its index still points at the original text.
 * Quotes survive, and so does the code inside `${…}`. A regex literal containing a
 * quote can blank the rest of its line, which only ever hides a match.
 */
export function maskJsSource(code: string): string {
  const out = code.split('')
  const n = code.length
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n') out[k] = ' '
  }
  // The brace depth at which each open `${` began, innermost last.
  const interpolations: number[] = []
  let depth = 0
  let i = 0
  const templateText = () => {
    const start = i
    while (i < n) {
      const c = code[i]
      if (c === '\\') {
        i += 2
      } else if (c === '`') {
        blank(start, i)
        i++
        return
      } else if (c === '$' && code[i + 1] === '{') {
        blank(start, i)
        i += 2
        interpolations.push(depth)
        return
      } else {
        i++
      }
    }
    blank(start, n)
  }
  while (i < n) {
    const c = code[i]
    const next = code[i + 1]
    if (c === '/' && next === '/') {
      const start = i
      while (i < n && code[i] !== '\n') i++
      blank(start, i)
    } else if (c === '/' && next === '*') {
      const close = code.indexOf('*/', i + 2)
      const stop = close < 0 ? n : close + 2
      blank(i, stop)
      i = stop
    } else if (c === '"' || c === "'") {
      const start = ++i
      while (i < n && code[i] !== c && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1
      blank(start, Math.min(i, n))
      i++
    } else if (c === '`') {
      i++
      templateText()
    } else if (c === '}' && interpolations.at(-1) === depth) {
      interpolations.pop()
      i++
      templateText()
    } else {
      if (c === '{') depth++
      else if (c === '}') depth--
      i++
    }
  }
  return out.join('')
}

interface FoundCall {
  /** The regex's first group, when it has one (the method name). */
  member: string
  /** The first argument, when it is a string literal with no interpolation. */
  literal: string | null
}

/** Calls matched on masked code. `re` ends at the open paren and must be global; the
 *  literal first argument is read back from the original text at the same index. */
function callsIn(code: string, masked: string, re: RegExp): FoundCall[] {
  const found: FoundCall[] = []
  for (const m of masked.matchAll(re)) {
    const after = m.index + m[0].length
    const quote = /^\s*(['"`])/.exec(masked.slice(after, after + 64))
    let literal: string | null = null
    if (quote) {
      const start = after + quote[0].length
      const end = masked.indexOf(quote[1]!, start)
      if (end >= 0) {
        const text = code.slice(start, end)
        if (!text.includes('${') && !text.includes('\\')) literal = text
      }
    }
    found.push({ member: m[1] ?? '', literal })
  }
  return found
}

const CTX_DB_CALL = /\bctx\s*\??\.\s*db\s*\??\.\s*([A-Za-z_$][\w$]*)\s*\(/g
const CTX_BACKEND_CALL = /\bctx\s*\??\.\s*backend\s*\??\.\s*call\s*\(/g
const CTX_APP_SURFACE = /\bctx\s*\??\.\s*(db|backend)\b/

/** The backend's ctx.db (prelude/ctx.mjs). `query` is the frontend's name for a read. */
const BACKEND_DB_METHODS = new Set(['insert', 'get', 'find', 'update', 'delete', 'count'])

const scriptFiles = (files: readonly WidgetFile[]) => files.filter((f) => /\.m?js$/.test(f.path) && f.code.trim())

/** The handler kinds whose first argument is NOT ctx, with the shape to write instead. */
const CTX_LAST_KINDS = [['api', '(req, ctx)'], ['events', '(evt, ctx)'], ['tools', '(input, ctx)']] as const

/** A handler written `(ctx, …)` under `kind`. Read off the entry's own object literal,
 *  one top-level entry at a time, and silent on anything else: a helper's parameter or
 *  a nested call must not look like a handler's. */
function handlersTakingCtxFirst(code: string, masked: string, kind: string): string[] {
  const out: string[] = []
  const key = `(?:'[^']*'|"[^"]*"|[\\w$]+)`
  const takesCtxFirst = new RegExp(
    `^\\s*(?:(?:async\\s+)?${key}\\s*\\(\\s*ctx\\b|${key}\\s*:\\s*(?:async\\b\\s*)?(?:function\\b\\s*[\\w$]*\\s*)?\\(\\s*ctx\\b|${key}\\s*:\\s*(?:async\\s+)?ctx\\s*=>)`
  )
  const block = new RegExp(`(?:^|[\\s{,])${kind}\\s*:\\s*\\{|\\b(?:const|let|var)\\s+${kind}\\s*=\\s*\\{`, 'g')
  for (const m of masked.matchAll(block)) {
    let depth = 0
    let start = m.index + m[0].length
    for (let i = start; i < masked.length; i++) {
      const c = masked[i]!
      if (c === '{' || c === '(' || c === '[') {
        depth++
      } else if ((c === '}' || c === ')' || c === ']') && depth > 0) {
        depth--
      } else if (depth === 0 && (c === ',' || c === '}')) {
        if (takesCtxFirst.test(masked.slice(start, i))) {
          const name = /^\s*(?:async\s+)?(?:'([^']*)'|"([^"]*)"|([\w$]+))/.exec(code.slice(start, i))
          out.push(name?.[1] ?? name?.[2] ?? name?.[3] ?? '')
        }
        if (c === '}') break
        start = i + 1
      }
    }
  }
  return out
}

/** Rules that need both halves, and a manifest that parsed. */
function lintAcrossHalves(frontend: readonly WidgetFile[], backend: readonly WidgetFile[], manifest: AppManifest): string[] {
  const issues = new Set<string>()
  const collections = Object.keys(manifest.collections ?? {})
  const routes = Object.keys(manifest.api ?? {})
  const undeclared = (path: string, name: string) =>
    `${path} uses collection '${name}', which app.json does not declare, so the call fails at run time. Add it under "collections" (${collections.length ? `declared: ${collections.join(', ')}` : 'none are declared yet'}) or use a declared name.`

  for (const f of scriptFiles(frontend)) {
    const masked = maskJsSource(f.code)
    for (const call of callsIn(f.code, masked, CTX_DB_CALL)) {
      if (call.member !== 'query') {
        issues.add(`${f.path} calls ctx.db.${call.member}(), which does not exist in the frontend: it can only read, with ctx.db.query(). Writes are backend-only, so add an api route that uses the backend's ctx.db and call it with ctx.backend.call().`)
      } else if (call.literal !== null && !collections.includes(call.literal)) {
        issues.add(undeclared(f.path, call.literal))
      }
    }
    for (const call of callsIn(f.code, masked, CTX_BACKEND_CALL)) {
      if (call.literal !== null && !routes.includes(call.literal)) {
        issues.add(`${f.path} calls ctx.backend.call('${call.literal}'), but app.json declares no such route, so the call rejects. Add it under "api" (${routes.length ? `declared: ${routes.join(', ')}` : 'none are declared yet'}) with a handler in ${BACKEND_ENTRY}, or use a declared name.`)
      }
    }
  }

  for (const f of scriptFiles(backend)) {
    const masked = maskJsSource(f.code)
    for (const call of callsIn(f.code, masked, CTX_DB_CALL)) {
      if (!BACKEND_DB_METHODS.has(call.member)) {
        issues.add(`${f.path} calls ctx.db.${call.member}(), which the backend does not have. Its ctx.db has ${[...BACKEND_DB_METHODS].join(', ')}.`)
      } else if (call.literal !== null && !collections.includes(call.literal)) {
        issues.add(undeclared(f.path, call.literal))
      }
    }
    if (f.path !== BACKEND_ENTRY) continue
    for (const [kind, shape] of CTX_LAST_KINDS) {
      for (const name of handlersTakingCtxFirst(f.code, masked, kind)) {
        issues.add(`${f.path}: ${kind} handler ${name ? `'${name}' ` : ''}takes ctx as its FIRST argument, but the runtime calls ${kind} handlers as ${shape}. Written this way ctx.db is undefined. Use the signature ${shape}.`)
      }
    }
  }
  return [...issues]
}

/**
 * Worth telling the model, not worth a repair round on their own (see buildVerifierLint).
 * Reading a `read: 'backend'` collection from the frontend is legal: the deployer gets
 * rows, so the author sees a working widget, and everyone else gets an empty page.
 */
export function lintWidgetBackendWarnings(files: readonly WidgetFile[]): string[] {
  const parsed = appManifestOf(files)
  if (!parsed?.ok) return []
  const collections = parsed.manifest.collections ?? {}
  const warnings = new Set<string>()
  for (const f of scriptFiles(splitTree(files).frontend)) {
    for (const call of callsIn(f.code, maskJsSource(f.code), CTX_DB_CALL)) {
      if (call.member !== 'query' || call.literal === null) continue
      if (collections[call.literal]?.read !== 'backend') continue
      warnings.add(`${f.path} reads collection '${call.literal}' with ctx.db.query, but app.json declares it read: 'backend'. Only the deployer gets rows; every other viewer gets an empty page. If they should see it, declare read: 'members' or 'public', or serve it through an api route. If only the deployer should, this is fine.`)
    }
  }
  return [...warnings]
}

/**
 * Lint the backend half of a tree. Returns user/model-facing issue strings; an empty
 * list for a tree with no backend at all (an ordinary widget is never penalised here)
 * unless its frontend calls a backend that is not there.
 */
export function lintWidgetBackend(files: readonly WidgetFile[], opts: BackendLintOptions = {}): string[] {
  const { frontend, backend, manifest: manifestFile } = splitTree(files)
  if (!backend.length && !manifestFile) {
    return scriptFiles(frontend)
      .filter((f) => CTX_APP_SURFACE.test(maskJsSource(f.code)))
      .map((f) => `${f.path} uses ctx.db or ctx.backend, but this widget has no backend, so those calls only ever answer empty. Write app.json and ${BACKEND_ENTRY}, or keep the data in ctx.store.`)
  }
  const issues: string[] = []

  // Half an app is the most common broken state: a manifest written before the entry, or
  // an entry whose manifest was never produced.
  if (!isAppWidget(files)) {
    if (manifestFile && !backend.some((f) => f.path === BACKEND_ENTRY)) {
      issues.push(`app.json is present but there is no ${BACKEND_ENTRY} — write the backend entry (export default { api, jobs, events, tools }) or remove app.json.`)
    } else if (!manifestFile) {
      issues.push(`backend/ files exist but there is no app.json — write the manifest (version 1, slug, name, and the jobs/api/collections the backend uses) or move the code out of backend/.`)
    }
  }

  let manifest: AppManifest | null = null
  const parsed = appManifestOf(files)
  if (parsed) {
    if (parsed.ok) manifest = parsed.manifest
    else issues.push(`app.json is invalid:\n${formatManifestIssues(parsed.issues)}`)
  }

  const sizeIssue = backend.length ? validateBackendFiles(files) : null
  if (sizeIssue) issues.push(sizeIssue)

  const known = new Set(backend.map((f) => f.path))
  const egress = new Set((manifest?.permissions?.egress ?? []).map((h) => h.toLowerCase()))

  for (const f of backend) {
    if (!f.path.endsWith('.js')) continue
    const code = f.code
    if (!code.trim()) continue

    const syntax = opts.syntaxError?.(code)
    if (syntax) issues.push(`${f.path} is not valid JavaScript and fails to parse: ${syntax}.`)

    for (const ref of importsOf(code)) {
      const spec = ref.specifier
      if (spec === PROCESSORS_SPECIFIER) continue
      if (/^https?:\/\//.test(spec)) {
        issues.push(`${f.path} imports '${spec}'. The backend runs on the server with no CDN access: write the code you need as a module under backend/ (or use ${PROCESSORS_SPECIFIER} for the built-in processors).`)
        continue
      }
      if (spec.startsWith('node:') || !/^\.\.?\//.test(spec)) {
        issues.push(`${f.path} imports '${spec}', which the backend runtime cannot provide (Web APIs only, no node: modules, no packages). Only relative imports within backend/ and ${PROCESSORS_SPECIFIER} resolve.`)
        continue
      }
      const target = resolvePath(f.path, spec)
      if (!target || !target.startsWith('backend/')) {
        issues.push(`${f.path} imports '${spec}', which leaves backend/. A backend module may only import other backend modules.`)
      } else if (!known.has(target)) {
        issues.push(`${f.path} imports '${spec}' but there is no ${target} in this widget.`)
      }
    }

    const stripped = stripComments(code)
    const browser = BROWSER_GLOBAL_RE.exec(stripped)
    if (browser) {
      issues.push(`${f.path} uses \`${browser[2]}\`, which does not exist on the server. Backend code has no DOM: keep rendering in index.js and move only data/logic here.`)
    }
    if (/(^|[^.\w$])fetch\s*\(/.test(stripped)) {
      issues.push(`${f.path} calls fetch() directly. Use ctx.http(url, init) — it is held to the hosts declared in app.json permissions.egress — so the deploy can prove where the backend talks.`)
    }
    for (const api of ['WebSocket', 'XMLHttpRequest', 'EventSource'] as const) {
      if (new RegExp(`(^|[^.\\w$])${api}\\s*\\(`).test(stripped)) {
        issues.push(`${f.path} uses ${api}, which a backend handler cannot keep open: handlers are request-scoped. Use ctx.http for requests and ctx.realtime.publish to push to viewers.`)
      }
    }
    for (const host of literalHttpHosts(stripped)) {
      if (!egress.has(host)) {
        issues.push(`${f.path} calls ctx.http against ${host}, which app.json does not declare. Add "${host}" to permissions.egress (exact hostnames, https only) or the call is refused at run time.`)
      }
    }
  }

  // Declared-but-unwritten handlers, read from the entry and its modules together: a
  // handler may be defined in a helper and spread into the default export.
  if (manifest) {
    const entry = backend.find((f) => f.path === BACKEND_ENTRY)
    if (entry && !/export\s+default\b/.test(entry.code)) {
      issues.push(`${BACKEND_ENTRY} has no default export. It must \`export default { api: {…}, jobs: {…}, events: {…}, tools: {…} }\`.`)
    }
    const all = backend.map((f) => stripComments(f.code)).join('\n')
    const declared: Array<[string, string[]]> = [
      ['route', Object.keys(manifest.api ?? {})],
      ['job', Object.keys(manifest.jobs ?? {})],
      ['event', manifest.events ?? []],
      ['tool', Object.keys(manifest.tools ?? {})]
    ]
    for (const [kind, names] of declared) {
      for (const name of names) {
        if (!mentionsHandler(all, name)) {
          issues.push(`app.json declares ${kind} '${name}' but nothing in backend/ defines a handler called ${name}. Add it under the matching key of the default export, or remove the declaration.`)
        }
      }
    }
    issues.push(...lintAcrossHalves(frontend, backend, manifest))
  }

  return issues
}
