// Source text helpers shared by the widget-source scanners (the performance lint and the CDN
// preload scan): lexical, not a parser — good enough to ask "is this text code or comment".

/** The source with every comment blanked to spaces (newlines kept, so indices still line up).
 *  Strings are left alone — and skipped over, so a `//` inside a URL is not a comment. */
export function withoutComments(code: string): string {
  const out = code.split('')
  for (let i = 0; i < code.length; i++) {
    const c = code[i]!
    const next = code[i + 1]
    if (c === '/' && next === '/') {
      for (; i < code.length && code[i] !== '\n'; i++) out[i] = ' '
    } else if (c === '/' && next === '*') {
      const end = code.indexOf('*/', i + 2)
      const stop = end < 0 ? code.length : end + 2
      for (; i < stop; i++) if (code[i] !== '\n') out[i] = ' '
      i = stop - 1
    } else if (c === '\'' || c === '"' || c === '`') {
      for (i++; i < code.length && code[i] !== c; i++) if (code[i] === '\\') i++
    }
  }
  return out.join('')
}
