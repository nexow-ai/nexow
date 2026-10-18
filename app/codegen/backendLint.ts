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
 * This catches the one shape generated code reliably takes — `kind: { name(…) {…} }` or
 * `kind: { name: async (…) => … }` — and stays quiet on anything it cannot read, because a
 * false "missing handler" would send a correct backend through a repair round.
 */
export function mentionsHandler(code: string, name: string): boolean {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[\\s{,])['"]?${escaped}['"]?\\s*[:(]`, 'm').test(code)
}

/**
 * Lint the backend half of a tree. Returns user/model-facing issue strings; an empty
 * list for a tree with no backend at all (an ordinary widget is never penalised here).
 */
export function lintWidgetBackend(files: readonly WidgetFile[], opts: BackendLintOptions = {}): string[] {
  const { backend, manifest: manifestFile } = splitTree(files)
  if (!backend.length && !manifestFile) return []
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
  }

  return issues
}
