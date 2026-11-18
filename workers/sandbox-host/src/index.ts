// The sandbox-host Worker: serves widget frames from their own origin.
//
//   https://<label>[-stg|-dev].nexowsandbox.com/f.html?app=<app origin>[&sb=<storage origin>]
//   https://bridge[-stg|-dev].nexowsandbox.com/b/sandbox.<hash>.js   (immutable, ONE shared URL)
//   https://<label>….nexowsandbox.com/clear                   (Clear-Site-Data for one label)
//   https://<label>….nexowsandbox.com/health                  (204; the app's reachability probe)
//
// WHY it exists and what must never change: docs/sandbox-origin-plan.md. In short, the frame
// is cross-SITE from the app (a different registrable domain), so no session cookie rides
// along on its requests, and each widget gets its own origin, so widgets stay isolated from
// each other. The HTTP cache is partitioned by site, so every `<label>.nexowsandbox.com`
// shares one cache partition: the bridge and every CDN library are fetched once.
//
// No bindings, no secrets, no cookies. A bug here has no path into accounts. The vars are
// public allow-lists.

import { sandboxCsp } from '../../../app/widgets/sandbox/csp'
import { bridgeHash, frameHtml, splitSandboxDocument } from '../../../app/widgets/sandbox/document'

interface Env {
  /** Comma-separated app origins that may frame (and be allowed to connect from) a sandbox. */
  APP_ORIGINS: string
  /** Optional comma-separated extra storage origins accepted for `sb` (beyond *.supabase.co). */
  ASSET_ORIGINS?: string
}

const { shell, script } = splitSandboxDocument()
let hashed: Promise<string> | null = null
const bridgeFile = () => (hashed ??= bridgeHash(script).then((h) => `sandbox.${h}.js`))

const list = (v?: string) => (v ?? '').split(',').map((s) => s.trim()).filter(Boolean)

function origin(raw: string | null): string | null {
  try {
    const u = new URL(raw ?? '')
    return u.origin === raw ? u.origin : null
  } catch {
    return null
  }
}

const SUPABASE_HOST = /^[a-z0-9-]+\.supabase\.(co|in)$/

/** The `sb` storage origin the CSP may add to img-src/media-src: https only, and either a
 *  Supabase host or an explicitly listed one. Anything else is ignored, never reflected. */
function storageOrigin(raw: string | null, env: Env): string | null {
  const o = origin(raw)
  if (!o) return null
  const u = new URL(o)
  if (u.protocol !== 'https:') return null
  return SUPABASE_HOST.test(u.hostname) || list(env.ASSET_ORIGINS).includes(o) ? o : null
}

/** The bridge's host: the same for every frame of an environment (`bridge`, `bridge-stg`,
 *  `bridge-dev`). The HTTP cache key includes the URL, so serving it from each frame's own
 *  `<label>.…` host would make every widget download it again; libraries share across labels
 *  because their URL does. Labels are base32 (no hyphen), so the suffix is unambiguous. */
function bridgeHost(hostname: string): string {
  const [first = '', ...rest] = hostname.split('.')
  const suffix = /-(stg|dev)$/.exec(first)?.[0] ?? ''
  return [`bridge${suffix}`, ...rest].join('.')
}

const COMMON: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  // The widget gets none of the powerful features; the host's own capabilities are not
  // delegated (the iframe also carries allow="").
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), bluetooth=()'
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    if (req.method !== 'GET' && req.method !== 'HEAD') return new Response('Method not allowed', { status: 405 })
    const url = new URL(req.url)

    if (url.pathname === '/health') return new Response(null, { status: 204, headers: { ...COMMON, 'Cache-Control': 'no-store' } })

    if (url.pathname === '/clear') {
      // "cache" is deliberately absent: the HTTP cache partition is shared by every label, and
      // one deleted widget must not evict everyone's libraries.
      return new Response(null, { status: 204, headers: { ...COMMON, 'Cache-Control': 'no-store', 'Clear-Site-Data': '"cookies", "storage"' } })
    }

    const file = await bridgeFile()
    if (url.pathname === `/b/${file}`) {
      return new Response(req.method === 'HEAD' ? null : script, {
        headers: {
          ...COMMON,
          'Content-Type': 'text/javascript; charset=utf-8',
          'Cache-Control': 'public, max-age=31536000, immutable',
          // Loaded cross-origin (from a frame's own host) with crossorigin="anonymous".
          'Access-Control-Allow-Origin': '*'
        }
      })
    }

    if (url.pathname === '/f.html') {
      const app = origin(url.searchParams.get('app'))
      const allowed = list(env.APP_ORIGINS)
      if (!app || !allowed.includes(app)) return new Response('Unknown app origin', { status: 400, headers: COMMON })
      const sb = storageOrigin(url.searchParams.get('sb'), env)
      const assets = ` ${app}${sb ? ` ${sb}` : ''}`
      const bridgeUrl = `https://${bridgeHost(url.hostname)}/b/${file}`
      // The external bridge needs its own script-src entry (the srcdoc form was inline). Exactly its
      // hashed URL, not 'self': nothing else on this origin is executable.
      const base = sandboxCsp(assets, ` ${app}`).replace("script-src 'unsafe-inline'", `script-src ${bridgeUrl} 'unsafe-inline'`)
      const csp = `${base}; frame-ancestors ${allowed.join(' ')}; base-uri 'none'; form-action 'none'`
      return new Response(req.method === 'HEAD' ? null : frameHtml(bridgeUrl, shell), {
        headers: {
          ...COMMON,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': csp,
          // Tiny and varies by query; a minute keeps a screen of widgets from re-fetching it,
          // while a deploy still reaches clients quickly.
          'Cache-Control': 'public, max-age=60'
        }
      })
    }

    return new Response('Not found', { status: 404, headers: COMMON })
  }
}
