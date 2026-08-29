// Output sanitation for generated widget modules — shared between the client
// (useWidgetAI) and the server (the widgets:build sweep persisting a detached
// build), so both sides strip model artifacts identically.
//
// As of sandbox-v28 this is also the ONLY owner of the rule. The sandbox used to carry a
// near-duplicate (`cleanModuleCode`, written as doubly-escaped regex inside a template
// literal) because raw model text was posted into the frame; the frame now receives
// module URLs, so stripping happens here, once, per file, before linking.

/** Strip an accidental wrapping markdown fence the model might add despite
 *  instructions. Tolerates an optional language tag, trailing spaces after it,
 *  CRLF, and a missing newline before the closing fence (common LLM output);
 *  leaves un-fenced code untouched.
 *
 *  Some models occasionally wrap the module in prose despite the contract:
 *  "I don't ..." followed by a ```js block. If that whole response reaches the
 *  sandbox, the browser imports the prose as JavaScript and throws errors like
 *  "Unexpected identifier 'don'". Prefer an explicit fenced code block when one
 *  exists, then fall back to trimming obvious prose before the module start. */
/** Which export marks the runnable module for this kind of artifact. A Wire ("link")
 *  exports connect(); a widget exports render(). Used only to pick the RIGHT fenced block
 *  when a model emits several — the wrong choice here means importing prose. */
const RUNNABLE_EXPORT = {
  widget: /export\s+(?:async\s+)?function\s+render\b|export\s+(?:const|let|var)\s+render\b|export\s*\{[^}]*\brender\b[^}]*\}/,
  link: /export\s+(?:async\s+)?function\s+connect\b|export\s+(?:const|let|var)\s+connect\b|export\s*\{[^}]*\bconnect\b[^}]*\}/
} as const

export type SanitizeMode = keyof typeof RUNNABLE_EXPORT

export function sanitizeCode(raw: string, mode: SanitizeMode = 'widget'): string {
  const runnable = RUNNABLE_EXPORT[mode]
  let code = raw.trim()
  const fullFence = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/
  const fullMatch = code.match(fullFence)
  if (fullMatch && fullMatch[1] !== undefined) return fullMatch[1].trim()

  const fences = [...code.matchAll(/(?:^|\r?\n)```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)\r?\n?```/g)]
    .map((m) => ({ lang: (m[1] || '').toLowerCase(), body: (m[2] || '').trim() }))
    .filter((m) => m.body)
  if (fences.length) {
    const jsLangs = new Set(['', 'js', 'jsx', 'javascript', 'mjs', 'ts', 'tsx', 'typescript'])
    const selected = fences.find((m) => runnable.test(m.body))
      ?? fences.find((m) => jsLangs.has(m.lang))
      ?? fences[0]!
    code = selected.body
  } else {
    const lines = code.split(/\r?\n/)
    const firstModuleLine = lines.findIndex((line) =>
      /^\s*(?:import\s|export\s|const\s|let\s|var\s|async\s+function\s|function\s|class\s)/.test(line)
    )
    if (firstModuleLine > 0) {
      const candidate = lines.slice(firstModuleLine).join('\n').trim()
      if (runnable.test(candidate)) {
        code = candidate
      }
    }
  }
  return code.trim()
}

/**
 * sanitizeCode over a widget's file tree — every `.js` module gets the same fence and
 * prose stripping the entry always had; data files (`.json`, `.css`, `.md`) pass through
 * untouched, since a stray fence around JSON is not something the sandbox will import.
 *
 * Exists because a tree is committed as `files` and `commitFields()` takes the entry from
 * there, so sanitizing a separate `code` string had no effect on what was stored.
 */
export function sanitizeTree<T extends { path: string; code: string }>(files: readonly T[], mode: SanitizeMode = 'widget'): T[] {
  return files.map((f) => (f.path.endsWith('.js') ? { ...f, code: sanitizeCode(f.code, mode) } : f))
}
