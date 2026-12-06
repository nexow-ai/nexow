// Markdown that cannot carry markup. Raw HTML in the source renders as visible text, and a
// link or image may only point at http(s), mailto or a relative path.
//
// This is the PRIMARY control for markdown that is not app-authored: Copilot and widget-chat
// replies (LLM output, prompt-injectable), widget docs (from other users via the marketplace)
// and board cards. sanitizeDocHtml stays behind it as a second layer. Only the bundled
// connection docs, which need their raw HTML tables, render with plain `marked` (`trusted`).

import { Marked } from 'marked'

const ALLOWED_SCHEMES = new Set(['http', 'https', 'mailto'])
const SCHEME = /^([a-z][a-z0-9+.-]*):/i

/** Remove whitespace and C0 control chars, which browsers ignore inside a URL scheme. */
function compactUrl(value: string): string {
  let out = ''
  for (const ch of value) if (ch.charCodeAt(0) > 0x20) out += ch
  return out
}

/**
 * The href/src itself when it is relative or uses an allowed scheme, otherwise '#'.
 *
 * marked passes entities through untouched (`javascript&#58;…`), and the browser decodes
 * them inside the attribute. So a `&` or `:` before the first `/`, `?` or `#` that is not an
 * allowed scheme counts as an attempt to smuggle one in.
 */
export function safeMarkdownHref(href: string): string {
  const compact = compactUrl(href)
  const scheme = SCHEME.exec(compact)
  if (scheme) return ALLOWED_SCHEMES.has(scheme[1]!.toLowerCase()) ? href : '#'
  const head = compact.split(/[/?#]/, 1)[0] ?? ''
  return head.includes('&') || head.includes(':') ? '#' : href
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A marked instance for untrusted markdown (see the header). Returning false from a
 *  renderer hands the token, now with a checked href, to marked's default renderer. */
export const safeMarked = new Marked({
  gfm: true,
  breaks: false,
  renderer: {
    html({ text }) {
      return escapeHtml(text)
    },
    link(token) {
      token.href = safeMarkdownHref(token.href)
      return false
    },
    image(token) {
      token.href = safeMarkdownHref(token.href)
      return false
    }
  }
})
