// The widget sandbox: the static HTML document that runs generated (untrusted)
// widget code inside an opaque-origin `sandbox="allow-scripts"` iframe. It can't
// reach the parent document, cookies, localStorage, or IndexedDB — all market
// data and trading flows over the postMessage bridge (see useWidgetBridge).
//
// Kept here, framework-free, so the iframe glue is lintable / testable and
// WidgetRuntime.vue stays thin.
//
// This file is the facade. The pieces live in ~/widgets/sandbox/: the ctx contract (types),
// the version + frame keys, the CSP, the mobile rescue stylesheet, and the emitted bridge
// script in five parts (bridge*.ts) that SANDBOX_SRCDOC concatenates in order.

import { MODULE_CDN_ORIGINS, SANDBOX_CSP, sandboxCsp } from '~/widgets/sandbox/csp'
import { MOBILE_READY_DIRECTIVE, isMobileReady, withMobileFillRoot } from '~/widgets/sandbox/mobile'
import { BRIDGE_PROLOGUE_SRC } from '~/widgets/sandbox/bridgePrologue'
import { BRIDGE_SCORES_SRC } from '~/widgets/sandbox/bridgeScores'
import { BRIDGE_SERVICES_SRC } from '~/widgets/sandbox/bridgeServices'
import { BRIDGE_BOOT_SRC } from '~/widgets/sandbox/bridgeBoot'
import { BRIDGE_LISTENERS_SRC } from '~/widgets/sandbox/bridgeListeners'

export type {
  WidgetUser,
  WidgetPersistenceStatus,
  WidgetPersistenceFlushResult,
  WidgetUsageEntry,
  WidgetRoomItem,
  WidgetRoomMember,
  WidgetRoomInfo,
  MapPlace,
  WalletTransferResult,
  WidgetApiInfo,
  WidgetAppMember,
  WidgetAppPresenceMember,
  WidgetAppTargetInfo,
  WidgetDbRow,
  WidgetDbQuery,
  WidgetDbPage,
  RenderCtx,
  WidgetModule,
  LinkCtx,
  LinkModule
} from '~/widgets/sandbox/types'
export { hash, SANDBOX_VERSION, frameKey, replFrameKey } from '~/widgets/sandbox/version'
export { MODULE_CDN_ORIGINS, sandboxCsp, MOBILE_READY_DIRECTIVE, isMobileReady }

// The sandbox document. Loaded as the iframe `srcdoc`. The inline module sets up
// the host bridge (console forwarding, data requests, subscriptions), then boots
// the widget code it receives via the 'init' message. `<\/script>` stays escaped
// so it survives both SFC and bundler parsing.
//
// Runtime consumers should prefer sandboxSrcdoc() below, which additionally
// whitelists the app's own Supabase storage origin in img-src. This static doc
// (no runtime config involved) is kept for tests and non-Nuxt contexts.
export const SANDBOX_SRCDOC = BRIDGE_PROLOGUE_SRC + BRIDGE_SCORES_SRC + BRIDGE_SERVICES_SRC + BRIDGE_BOOT_SRC + BRIDGE_LISTENERS_SRC

// Cached: the srcdoc string keys iframe identity in the runtimes, so it must be
// stable across calls within a session.
let _appSrcdoc: string | null = null

/**
 * The sandbox document with the app's own origin(s) allowed in img-src, media-src
 * and connect-src:
 * - the Supabase storage origin, so a dropped-image widget (imageWidgetCode) can
 *   display the file it just uploaded there. ASSETS ONLY — it is deliberately kept
 *   out of connect-src (see sandboxCsp).
 * - the app's own origin, so ctx.image(url)/ctx.video(url)/ctx.map.tileUrl() — which
 *   route through /api/connections/image, /api/connections/video and /api/maps/tile
 *   on THIS origin — both DISPLAY and can be read back by a library (a WebGL texture,
 *   a canvas composite, html-to-image's inliner). window is guarded because this
 *   module is also imported by unit tests with no DOM.
 * Falls back to the static SANDBOX_SRCDOC when neither is reachable.
 */
export function sandboxSrcdoc(opts?: {
  fillRootChild?: boolean
  /** The entry module's source: when it carries MOBILE_READY_DIRECTIVE, `fillRootChild` adds
   *  no rescue stylesheet (the base document already makes #root fill the frame). */
  entryCode?: string
  preloads?: readonly string[]
}): string {
  const base = baseSandboxSrcdoc()
  const doc = opts?.fillRootChild && !isMobileReady(opts.entryCode) ? withMobileFillRoot(base) : base
  return opts?.preloads?.length ? withModulePreloads(doc, opts.preloads) : doc
}

function baseSandboxSrcdoc(): string {
  if (_appSrcdoc) return _appSrcdoc
  let assets = ''
  let connect = ''
  try {
    // Lazy + guarded: this module is imported by unit tests with no Nuxt app.
    const url = (useRuntimeConfig().public as { supabase?: { url?: string } }).supabase?.url
    if (typeof url === 'string' && url) assets += ` ${new URL(url).origin}`
  } catch {
    // Outside a Nuxt app context — the static doc is the right answer there.
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    assets += ` ${window.location.origin}`
    connect += ` ${window.location.origin}`
  }
  _appSrcdoc = assets || connect
    ? SANDBOX_SRCDOC.replace(SANDBOX_CSP, sandboxCsp(assets, connect))
    : SANDBOX_SRCDOC
  return _appSrcdoc
}

const attr = (v: string) => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * Start the widget's CDN libraries loading at DOCUMENT PARSE rather than when its code first
 * runs. A sandboxed (opaque-origin) frame never reads the HTTP cache — measured: a library
 * served `immutable` came off the network again on every reload — so every widget boot
 * downloads its libraries afresh, and it used to start only after the host handshake
 * (`init`) had delivered the code and the code had executed. With a busy main thread (a screen
 * of widgets booting) that gap is hundreds of milliseconds of idle network. The hints put the
 * fetch (and the connection setup behind it) in that gap.
 *
 * Defence in depth: only https URLs on the module CDNs the CSP already allows are emitted,
 * attribute-escaped — whatever the caller passes, this cannot inject markup or reach a new
 * origin. At most a handful, in order of appearance.
 */
export function withModulePreloads(srcdoc: string, urls: readonly string[]): string {
  const allowed = new Set<string>(MODULE_CDN_ORIGINS)
  const clean: URL[] = []
  for (const raw of urls) {
    let u: URL
    try {
      u = new URL(raw)
    } catch {
      continue
    }
    if (u.protocol === 'https:' && allowed.has(u.origin) && !clean.some((c) => c.href === u.href)) clean.push(u)
    if (clean.length >= 6) break
  }
  if (!clean.length) return srcdoc
  const origins = [...new Set(clean.map((u) => u.origin))].slice(0, 3)
  const hints =
    origins.map((o) => `<link rel="preconnect" href="${attr(o)}" crossorigin>`).join('')
    + clean.map((u) => `<link rel="modulepreload" href="${attr(u.href)}">`).join('')
  // Straight after the CSP meta (the first thing in <head>), so the policy governs the hints.
  // A replacer FUNCTION: a URL may legitimately contain `$`, which a replacement string would read as a pattern.
  return srcdoc.replace('<style>', () => `${hints}<style>`)
}
