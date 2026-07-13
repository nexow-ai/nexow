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
