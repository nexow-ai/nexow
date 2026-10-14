// Which CDN libraries will a widget import? — so the sandbox can start fetching them at
// document parse instead of after the host handshake (see withModulePreloads in
// ~/widgets/sandbox for why that gap exists and what it costs).
//
// A SCAN, not an analysis: only import specifiers that are plain string literals can be
// known without running the code (`import('https://esm.sh/x@1')`, `import a from 'https://…'`,
// `import 'https://…'`). Anything computed at runtime is simply not hinted — the cost of a
// miss is the load being as late as it always was, never a wrong fetch. The sandbox re-checks
// every URL against the CDN allowlist before emitting it, so this module only has to be
// useful, not trusted.
import { MODULE_CDN_ORIGINS } from '~/widgets/sandbox'
import { withoutComments } from '~/widgets/stripComments'
import type { WidgetFile } from '~/widgets/files'

/** A string-literal https specifier: no template holes, quotes, spaces or escapes. */
const URL_BODY = String.raw`(https:\/\/[^'"\x60\s)$\\{}]+)`
const PATTERNS = [
  // A dynamic import must END at the literal (`)` or `,`): `import('https://esm.sh/' + name)` is the
  // start of a computed specifier, not a library.
  new RegExp(String.raw`\bimport\s*\(\s*(['"\x60])${URL_BODY}\1\s*[,)]`, 'g'), // import('https://…')
  new RegExp(String.raw`\bfrom\s*(['"])${URL_BODY}\1`, 'g'), //            import a from 'https://…'
  new RegExp(String.raw`\bimport\s*(['"])${URL_BODY}\1`, 'g') //           import 'https://…'
]

/** Imported with `import()`/`from` but not a script — a preload would be refused (wrong MIME)
 *  and log a console error into the widget's own Logs tab. */
const NOT_A_MODULE = /\.(?:css|json|wasm|svg|png|jpe?g|gif|webp|avif|woff2?|ttf|otf|map)$/i

/** The most hints worth emitting: each is a connection and a download. */
export const MAX_PRELOADS = 6

/**
 * The CDN module URLs a widget imports by string literal, in order of first appearance and
 * de-duplicated, restricted to the origins the sandbox CSP allows scripts from.
 */
export function cdnPreloadUrls(files: readonly Pick<WidgetFile, 'path' | 'code'>[]): string[] {
  const allowed = new Set<string>(MODULE_CDN_ORIGINS)
  const hrefs: string[] = []
  for (const f of files) {
    if (!f.path.endsWith('.js') && !f.path.endsWith('.mjs')) continue
    const code = withoutComments(f.code)
    const here: { at: number; href: string }[] = []
    for (const re of PATTERNS) {
      for (const m of code.matchAll(re)) {
        let u: URL
        try {
          u = new URL(m[2]!)
        } catch {
          continue
        }
        if (!allowed.has(u.origin) || u.pathname === '/' || NOT_A_MODULE.test(u.pathname)) continue
        here.push({ at: m.index ?? 0, href: u.href })
      }
    }
    // Order of appearance WITHIN a file (the three patterns are scanned one after another),
    // files in tree order — the entry's imports are the ones needed first.
    here.sort((a, b) => a.at - b.at)
    for (const { href } of here) if (!hrefs.includes(href)) hrefs.push(href)
  }
  return hrefs.slice(0, MAX_PRELOADS)
}
