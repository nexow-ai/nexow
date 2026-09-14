/**
 * The Shiki language for a widget file, from its PATH.
 *
 * A path is a far better signal than the contents (guessCodeLanguage below is the
 * fallback for strings that arrive with no name at all), and it matters now that a widget
 * routinely carries a README and may carry .json fixtures or a .css file — all of which
 * used to render as JavaScript. Every id here is in highlight.client.ts's LOADED_LANGS;
 * anything else falls back to javascript there anyway.
 */
export function languageForPath(path: string): string {
  if (path.endsWith('.json')) return 'json'
  if (path.endsWith('.css')) return 'css'
  if (path.endsWith('.md')) return 'markdown'
  return 'javascript'
}

/** Best-effort language guess for a raw code string (no markdown fences). */
export function guessCodeLanguage(source: string): string {
  const t = source.trim()
  if (!t) return 'javascript'
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      JSON.parse(t)
      return 'json'
    } catch {
      /* not JSON */
    }
  }
  return 'javascript'
}

/** True when `source` looks like a code blob rather than prose/markdown. */
export function isLikelyCode(source: string): boolean {
  const t = source.trim()
  if (!t) return false
  if (t.includes('```')) return false
  if (t.startsWith('{') || t.startsWith('[')) {
    try {
      JSON.parse(t)
      return true
    } catch {
      /* not JSON */
    }
  }
  return /^(export\s+)?(async\s+)?function\s|^(import|const|let|var)\s/m.test(t)
}
