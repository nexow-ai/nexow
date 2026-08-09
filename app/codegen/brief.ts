// How a venue reference doc is trimmed for injection into the codegen prompt.
//
// Pure and Nuxt-free on purpose: BOTH doc loaders call it — the client's
// (app/connections/connectionDocs.ts, which is built on a Vite `import.meta.glob`
// and therefore cannot be imported server-side) and Nitro's
// (server/utils/connectionDocs.ts, which reads the same files from server assets).
// Keeping the rule here is what stops platform and private mode from capping context
// differently.

/**
 * Trim a brief and, when it is cut, say WHERE the rest is.
 *
 * Most venue briefs overflow the 3,000-char cap, and a bare "…(truncated)" told the
 * model only that something was missing — not that the full text is one get_venue_doc
 * call away, and not which path to ask for. Naming the path turns a dead end into a
 * retrieval it can actually perform.
 */
export function briefText(text: string, relPath: string, maxChars: number): string {
  const trimmed = text.trim()
  if (trimmed.length <= maxChars) return trimmed
  return (
    `${trimmed.slice(0, maxChars)}\n…(truncated — this is the first ${maxChars} characters. ` +
    `Call get_venue_doc('${relPath}') for the full reference before relying on exact endpoints, ` +
    'parameters or response fields.)'
  )
}
