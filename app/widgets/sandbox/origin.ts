// Where a widget frame loads from: its own origin on the sandbox host
// (https://<label>.nexowsandbox.com, see workers/sandbox-host and docs/sandbox-origin-plan.md),
// or, when that is off or unreachable, the inline `srcdoc` document (opaque origin).
//
// Off by default: `runtimeConfig.public.sandboxHost` is empty until a deploy sets it, so dev,
// tests and self-hosts keep today's behaviour byte for byte.

import { ref } from 'vue'

export const SANDBOX_FRAME_ATTR = 'allow-scripts allow-same-origin'
export const SRCDOC_FRAME_ATTR = 'allow-scripts'

const LABEL_KEY = 'nexow-sandbox-labels'
const BUCKET_KEY = 'nexow-sandbox-bucket'
const FORCE_KEY = 'nexow-sandbox-origin'
const PROBE_MS = 4000

interface SandboxConfig { host: string, suffix: string, rollout: number, supabase: string }

function config(): SandboxConfig {
  try {
    const p = useRuntimeConfig().public as { sandboxHost?: string, sandboxSuffix?: string, sandboxRollout?: number, supabase?: { url?: string } }
    let supabase = ''
    try { supabase = p.supabase?.url ? new URL(p.supabase.url).origin : '' } catch { /* malformed → omit */ }
    return { host: p.sandboxHost || '', suffix: p.sandboxSuffix || '', rollout: Number(p.sandboxRollout ?? 100), supabase }
  } catch {
    return { host: '', suffix: '', rollout: 0, supabase: '' } // outside a Nuxt app (unit tests)
  }
}

function storage(): Storage | null {
  try { return typeof localStorage === 'undefined' ? null : localStorage } catch { return null }
}

/** Random 128-bit base32 label. Random rather than derived from the id: it must be unique per
 *  widget (two widgets sharing a label would share an origin) and must not be linkable across
 *  users, and it appears in Origin/Referer toward CDNs. */
function randomLabel(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const A = 'abcdefghijklmnopqrstuvwxyz234567'
  let bits = 0, acc = 0, out = ''
  for (const b of bytes) {
    acc = (acc << 8) | b
    bits += 8
    while (bits >= 5) { out += A[(acc >>> (bits - 5)) & 31]; bits -= 5 }
  }
  return out + (bits > 0 ? A[(acc << (5 - bits)) & 31] : '')
}

function readLabels(): Record<string, string> {
  try { return JSON.parse(storage()?.getItem(LABEL_KEY) ?? '{}') as Record<string, string> } catch { return {} }
}

/** The stable per-device origin label for a widget/link/terminal id. Kept in localStorage so
 *  the widget's own origin-scoped storage survives reloads. Without storage a label lasts
 *  for the page's life only. */
const memory = new Map<string, string>()
export function frameLabel(id: string): string {
  const known = memory.get(id) ?? readLabels()[id]
  if (known) { memory.set(id, known); return known }
  const label = randomLabel()
  memory.set(id, label)
  try {
    const all = readLabels()
    all[id] = label
    storage()?.setItem(LABEL_KEY, JSON.stringify(all))
  } catch { /* quota/private mode: in-memory only */ }
  return label
}

function forgetLabel(id: string): string | undefined {
  const label = memory.get(id) ?? readLabels()[id]
  memory.delete(id)
  try {
    const all = readLabels()
    delete all[id]
    storage()?.setItem(LABEL_KEY, JSON.stringify(all))
  } catch { /* ignore */ }
  return label
}

/** Session health of the sandbox host: `null` = not probed yet, `false` = fall back to srcdoc. */
export const sandboxHostUp = ref<boolean | null>(null)
let probing: Promise<void> | null = null

function inRollout(c: SandboxConfig): boolean {
  const force = storage()?.getItem(FORCE_KEY)
  if (force === '1') return true
  if (force === '0') return false
  if (c.rollout >= 100) return true
  if (c.rollout <= 0) return false
  let bucket = Number(storage()?.getItem(BUCKET_KEY))
  if (!Number.isFinite(bucket) || bucket <= 0) {
    bucket = 1 + Math.floor(Math.random() * 100)
    try { storage()?.setItem(BUCKET_KEY, String(bucket)) } catch { /* per-session bucket */ }
  }
  return bucket <= c.rollout
}

function hostFor(label: string, c: SandboxConfig): string {
  return `${label}${c.suffix}.${c.host}`
}

/** One reachability probe per session, with a short deadline. The app's service worker does
 *  not cover a foreign origin, so offline (or a blocked host, or DNS not yet set up) is detected
 *  here and every frame falls back to srcdoc. `no-cors`: any HTTP response resolves (opaque),
 *  only a network failure rejects, and no CORS headers are needed on the host. */
export function probeSandboxHost(): Promise<void> {
  if (probing) return probing
  const c = config()
  if (!c.host || typeof fetch === 'undefined') { sandboxHostUp.value = false; return (probing = Promise.resolve()) }
  const ctl = new AbortController()
  const timer = setTimeout(() => ctl.abort(), PROBE_MS)
  probing = fetch(`https://${hostFor('probe', c)}/health`, { mode: 'no-cors', cache: 'no-store', credentials: 'omit', signal: ctl.signal })
    .then(() => { sandboxHostUp.value = true }, () => { sandboxHostUp.value = false })
    .finally(() => clearTimeout(timer))
  return probing
}

export interface RemoteFrame { src: string, sandbox: string }

/** The `src`/`sandbox` for a frame on the sandbox host, or null when it must use `srcdoc`
 *  (feature off, not in the rollout, host unreachable, or a caller that opts out: the mobile
 *  WebView embed and prepared native graphs stay on srcdoc until verified separately). */
export function remoteFrame(id: string, opts: { allow?: boolean } = {}): RemoteFrame | null {
  if (opts.allow === false || typeof window === 'undefined') return null
  const c = config()
  if (!c.host || !inRollout(c)) return null
  if (sandboxHostUp.value === null) void probeSandboxHost()
  if (sandboxHostUp.value !== true) return null
  const q = new URLSearchParams({ app: window.location.origin })
  if (c.supabase) q.set('sb', c.supabase)
  return { src: `https://${hostFor(frameLabel(id), c)}/f.html?${q}`, sandbox: SANDBOX_FRAME_ATTR }
}

/** The origin a frame's messages must come from: its real origin, or 'null' for srcdoc. */
export function frameOrigin(el: HTMLIFrameElement | null | undefined): string {
  const src = typeof el?.getAttribute === 'function' ? el.getAttribute('src') : null
  if (!src) return 'null'
  try { return new URL(src).origin } catch { return 'null' }
}

/** postMessage target for a frame: its exact origin, or '*' for an opaque (srcdoc) one. */
export function frameTarget(el: HTMLIFrameElement | null | undefined): string {
  const o = frameOrigin(el)
  return o === 'null' ? '*' : o
}

/** Delete the frame-origin storage (localStorage, IndexedDB, cookies) a removed widget's origin
 *  accumulated, and forget its label. Best effort: Clear-Site-Data is not in Safari. */
export function clearSandboxStorage(id: string): void {
  const c = config()
  const label = forgetLabel(id)
  if (!c.host || !label || typeof fetch === 'undefined') return
  void fetch(`https://${hostFor(label, c)}/clear`, { mode: 'no-cors', credentials: 'include', keepalive: true }).catch(() => {})
}
