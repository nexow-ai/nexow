import { MODULE_CDN_ORIGINS } from './sandbox/csp'
import { importsOf, moduleDataUrl } from './moduleGraph'
import { requestNativePersistence } from './mobilePersistence/native'
import type { WidgetFile } from './files'
import { withoutComments } from './stripComments'

const origins = new Set<string>([...MODULE_CDN_ORIGINS, 'https://cdn.esm.sh'])
export function safeNativeModuleUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash && origins.has(url.origin)
      && ![...url.searchParams.keys()].some(key => /token|secret|auth|signature|password|credential|jwt|key$/i.test(key.replace(/[^a-z0-9]/gi, '')))
  } catch { return false }
}
export interface NativeModuleSource { url: string; baseUrl: string; source: string }
type Load = (url: string) => Promise<NativeModuleSource | null>
function requireCacheableModule(source: string) {
  const code = withoutComments(source)
  const literalImports = new Set(importsOf(code).filter(ref => ref.dynamic).map(ref => ref.statementStart))
  // Conservative: leave worker/WASM URLs and computed imports to the original
  // online module. A data URL would change their base or hide an uncached edge.
  if (/\bimport\s*\.\s*meta\b/.test(code) || [...code.matchAll(/\bimport\s*\(/g)].some(match => !literalImports.has(match.index))) {
    throw new Error('This widget needs a connection for library assets or computed imports. Your saved changes are retained.')
  }
}

/** Uses the SAME import scanner/data-URL mechanism as the canonical widget file
 * graph. Relative library dependencies become absolute keys in one import map,
 * allowing cycles and diamonds without nested/exponentially duplicated modules. */
export async function cachedWidgetModuleImports(files: readonly WidgetFile[], load: Load): Promise<Record<string, string>> {
  const sources = new Map<string, string>()
  const waiting: string[] = []
  const add = (value: string) => {
    if (!safeNativeModuleUrl(value)) throw new Error('A widget module cannot be safely prepared offline.')
    if (!sources.has(value) && !waiting.includes(value)) waiting.push(value)
  }
  for (const file of files) {
    requireCacheableModule(file.code)
    for (const ref of importsOf(file.code)) if (/^https?:\/\//.test(ref.specifier)) add(ref.specifier)
  }
  let bytes = 0
  while (waiting.length) {
    if (sources.size >= 400) throw new Error('This widget has too many external modules for offline use.')
    const url = waiting.shift()!
    if (sources.has(url)) continue
    const module = await load(url)
    if (!module || module.url !== url || !safeNativeModuleUrl(module.baseUrl) || typeof module.source !== 'string') throw new Error('A required widget library has not been saved yet. Connect to prepare it.')
    bytes += new TextEncoder().encode(module.source).byteLength
    if (bytes > 32 * 1024 * 1024) throw new Error('This widget’s libraries exceed offline storage limits.')
    let source = module.source
    requireCacheableModule(source)
    const refs = importsOf(source)
    // Register before following children, so an ESM cycle terminates.
    sources.set(url, '')
    for (const ref of [...refs].reverse()) {
      if (ref.specifier.startsWith('data:')) continue
      const absolute = new URL(ref.specifier, module.baseUrl).href
      add(absolute)
      source = source.slice(0, ref.start) + absolute + source.slice(ref.end)
    }
    sources.set(url, source)
  }
  return Object.fromEntries([...sources].map(([url, source]) => [url, moduleDataUrl(source)]))
}

export async function widgetModuleCachePlan(files: readonly WidgetFile[], load: Load, offline: boolean): Promise<{ imports: Record<string,string>; warning: string | null }> {
  try { return { imports: await cachedWidgetModuleImports(files, load), warning: null } }
  catch (error) {
    if (offline) throw error
    // An all-or-nothing override: never partially convert a working CDN graph.
    return { imports: {}, warning: error instanceof Error ? error.message : 'This widget’s libraries need a connection.' }
  }
}
export async function prepareWidgetModules(payload: { code: string; files?: WidgetFile[] }, scope: { ownerId: string; widgetId: string }, offline: boolean) {
  return widgetModuleCachePlan(payload.files?.length ? payload.files : [{ path: 'index.js', code: payload.code }],
    url => requestNativePersistence<NativeModuleSource | null>(offline ? 'readModule' : 'loadModule', { ...scope, url }), offline)
}
