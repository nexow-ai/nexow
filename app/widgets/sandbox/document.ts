// The sandbox document, assembled once and shared by both ways of loading it:
//   - `srcdoc` (opaque origin): the whole string, inline (~/widgets/sandbox);
//   - the sandbox-host Worker (workers/sandbox-host): a tiny `f.html` shell plus the same
//     bridge as an external, content-hashed, immutable-cached script.
// Both are cut from this one string so they cannot drift. Framework-free (no Nuxt imports)
// because the Worker bundles this file.

import { BRIDGE_PROLOGUE_SRC } from './bridgePrologue'
import { BRIDGE_SCORES_SRC } from './bridgeScores'
import { BRIDGE_SERVICES_SRC } from './bridgeServices'
import { BRIDGE_BOOT_SRC } from './bridgeBoot'
import { BRIDGE_LISTENERS_SRC } from './bridgeListeners'

export const SANDBOX_SRCDOC = BRIDGE_PROLOGUE_SRC + BRIDGE_SCORES_SRC + BRIDGE_SERVICES_SRC + BRIDGE_BOOT_SRC + BRIDGE_LISTENERS_SRC

const SCRIPT_OPEN = '<script>'
const SCRIPT_CLOSE = '</script></body></html>'
const CSP_META = /<meta http-equiv="Content-Security-Policy" content="[^"]*">/

/**
 * Cut the srcdoc into the HTML shell and the bridge script.
 *
 * The CSP `<meta>` is dropped from the shell on purpose: the host serves the policy as an
 * HTTP header, and a surviving meta would INTERSECT with it — the static meta's
 * `connect-src 'none'` would silently cancel the app-origin connect grant in the header.
 */
export function splitSandboxDocument(srcdoc: string = SANDBOX_SRCDOC): { shell: string, script: string } {
  const open = srcdoc.indexOf(SCRIPT_OPEN)
  const close = srcdoc.lastIndexOf(SCRIPT_CLOSE)
  if (open < 0 || close < open || srcdoc.indexOf(SCRIPT_OPEN, open + 1) >= 0) {
    throw new Error('sandbox document no longer has exactly one <script> block')
  }
  const shell = srcdoc.slice(0, open).replace(CSP_META, '')
  return { shell, script: srcdoc.slice(open + SCRIPT_OPEN.length, close) }
}

/** `f.html`: the shell with the bridge as an external classic script (same position the
 *  inline one had: after `#root`, so it runs once the mount point exists). `bridgeUrl` is
 *  ABSOLUTE and the same for every frame of an environment: the HTTP cache key includes the
 *  URL, so a per-widget host would re-download the bridge once per widget. `crossorigin` so a
 *  runtime error in it keeps its message instead of the opaque "Script error." */
export function frameHtml(bridgeUrl: string, shell: string = splitSandboxDocument().shell): string {
  return `${shell}<script src="${bridgeUrl}" crossorigin="anonymous"></script></body></html>`
}

/** Content hash for the bridge's file name — the name changes iff the bytes do, so it can be
 *  `immutable` and a deploy never serves a stale bridge. */
export async function bridgeHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script))
  return [...new Uint8Array(digest).slice(0, 8)].map((b) => b.toString(16).padStart(2, '0')).join('')
}
