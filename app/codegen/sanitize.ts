// Output sanitation for generated widget modules — shared between the client
// (useWidgetAI) and the server (the widgets:build sweep persisting a detached
// build), so both sides strip model artifacts identically.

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
export function sanitizeCode(raw: string): string {
  let code = raw.trim()
  const fullFence = /^```[a-zA-Z0-9_-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/
  const fullMatch = code.match(fullFence)
  if (fullMatch && fullMatch[1] !== undefined) return fullMatch[1].trim()

  const fences = [...code.matchAll(/(?:^|\r?\n)```([a-zA-Z0-9_-]*)[ \t]*\r?\n([\s\S]*?)\r?\n?```/g)]
    .map((m) => ({ lang: (m[1] || '').toLowerCase(), body: (m[2] || '').trim() }))
    .filter((m) => m.body)
  if (fences.length) {
    const renderExport = /export\s+(?:async\s+)?function\s+render\b|export\s+(?:const|let|var)\s+render\b|export\s*\{[^}]*\brender\b[^}]*\}/
    const jsLangs = new Set(['', 'js', 'jsx', 'javascript', 'mjs', 'ts', 'tsx', 'typescript'])
    const selected = fences.find((m) => renderExport.test(m.body))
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
      if (/export\s+(?:async\s+)?function\s+render\b|export\s+(?:const|let|var)\s+render\b|export\s*\{[^}]*\brender\b[^}]*\}/.test(candidate)) {
        code = candidate
      }
    }
  }
  return code.trim()
}
