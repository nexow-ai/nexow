// Is this terminal input a finished expression?
//
// The Logs tab's command line is a one-row textarea, so Enter has to decide
// between "run it" and "the user is still typing". Pasting a multi-line object
// literal is the common case and firing a SyntaxError at it feels broken, so
// Enter submits only when every bracket, quote and comment has been closed.
//
// Deliberately a character scanner, not a parser: it runs on every keystroke and
// only has to answer one question. It does NOT track regex literals — telling
// `/re/` from division needs real parse context — so an unclosed brace inside a
// regex reads as unbalanced. Ctrl/Cmd+Enter is the escape hatch for that.

const OPEN = '([{'
const CLOSE = ')]}'

/**
 * True when `src` has no unterminated bracket, string, template or block
 * comment. Empty input counts as balanced (the caller decides what to do with
 * nothing).
 */
export function isBalanced(src: string): boolean {
  // Holds bracket characters plus the sentinel '$' pushed by a template
  // interpolation, so a `}` closing `${` cannot also close an object literal.
  const stack: string[] = []
  let quote: '"' | "'" | '`' | null = null
  // Template literals nest: `a${ `b${c}` }` needs a depth, not a flag.
  const templates: number[] = []
  let inLine = false
  let inBlock = false

  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    const next = src[i + 1]

    if (inLine) {
      if (c === '\n') inLine = false
      continue
    }

    if (inBlock) {
      if (c === '*' && next === '/') { inBlock = false; i++ }
      continue
    }

    if (quote) {
      if (c === '\\') { i++; continue }
      if (quote === '`' && c === '$' && next === '{') {
        // Step out of the template and into expression context. The '$' sentinel
        // means the matching '}' returns here instead of closing an object.
        templates.push(stack.length)
        stack.push('$')
        quote = null
        i++
        continue
      }
      if (c === quote) quote = null
      continue
    }

    if (c === '/' && next === '/') { inLine = true; i++; continue }
    if (c === '/' && next === '*') { inBlock = true; i++; continue }

    if (c === '"' || c === "'" || c === '`') { quote = c; continue }

    if (OPEN.includes(c)) { stack.push(c); continue }

    if (CLOSE.includes(c)) {
      const top = stack.pop()
      if (top === undefined) return false
      // Closing the brace of a `${` puts us back inside the template literal.
      if (top === '$') {
        if (c !== '}') return false
        templates.pop()
        quote = '`'
        continue
      }
      if (OPEN.indexOf(top) !== CLOSE.indexOf(c)) return false
      continue
    }
  }

  return !stack.length && !quote && !inBlock
}
