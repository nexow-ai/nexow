// What a widget (or a wire) says on the inter-widget bus, read statically from its source.
//
// Two consumers, one rule: read EVERY frontend file. The builder writes widgets as small
// modules (index.js + lib/*.js), and the ctx.emit / ctx.on calls routinely live in a
// sub-module that wires the UI — so a check that read `version.code` (the entry file
// alone) told people a perfectly wireable widget "never emits events", and the wire
// generator was handed an index.js with no topics in it and had to guess them.
//
//  · scanBusTopics / scanWireTopics feed the wire editor's endpoint advisories, down to
//    the TOPIC: "this wire sends `symbol` to B, but B only listens for `ticker`" is the
//    commonest way a correctly-generated wire still does nothing.
//  · wireSource is what the wire generator is shown of each endpoint: the whole frontend
//    tree when it is small, and otherwise only the code around each bus call — the model
//    needs the topics and the payload shapes, not 200k characters of chart rendering.
//
// Lexical, not a parser (see ~/widgets/stripComments): good enough to tell a call from a
// comment, and wrong only in ways that make an advisory stay quiet, never shout.

import { withoutComments } from '~/widgets/stripComments'
import { isFrontendPath, versionFiles, type VersionLike } from '~/widgets/files'

export interface BusTopics {
  /** Literal topics passed to ctx.emit(). */
  emits: string[]
  /** Literal topics passed to ctx.on(). */
  reacts: string[]
  /** Calls ctx.emit at all — with a literal topic or a computed one. */
  emitsAny: boolean
  reactsAny: boolean
  /** Some emit/on call names its topic with an expression, so the literal list above may
   *  be incomplete: a "never listens for X" verdict is not safe to give. */
  dynamicEmit: boolean
  dynamicReact: boolean
}

export interface WireTopics {
  fromA: string[]
  toB: string[]
  fromB: string[]
  toA: string[]
  /** Some call names its topic with an expression. */
  dynamic: boolean
}

// `ctx.emit('symbol'` / `ctx?.on("tf"` / `ctx.emit(`click:${name}`` — the method, then
// an optional leading string literal. A template literal with a substitution is not a
// literal topic.
function calls(code: string, methods: string): { method: string, topic: string | null }[] {
  const re = new RegExp(String.raw`\bctx\s*\??\.\s*(${methods})\s*\(\s*(?:(['"\x60])((?:(?!\2)[^\\\n])*)\2)?`, 'g')
  const src = withoutComments(code)
  const out: { method: string, topic: string | null }[] = []
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const quote = m[2]
    const raw = m[3]
    const literal = raw !== undefined && !(quote === '`' && raw.includes('${'))
    out.push({ method: m[1]!, topic: literal ? raw! : null })
  }
  return out
}

const uniq = (xs: string[]) => [...new Set(xs)]

/** The topics a widget's code emits and reacts to. Pass `scannableCode(version)`. */
export function scanBusTopics(code: string): BusTopics {
  const found = calls(code, 'emit|on')
  const of = (method: string) => found.filter((c) => c.method === method)
  const emit = of('emit')
  const on = of('on')
  return {
    emits: uniq(emit.flatMap((c) => (c.topic ? [c.topic] : []))),
    reacts: uniq(on.flatMap((c) => (c.topic ? [c.topic] : []))),
    emitsAny: emit.length > 0,
    reactsAny: on.length > 0,
    dynamicEmit: emit.some((c) => c.topic === null),
    dynamicReact: on.some((c) => c.topic === null)
  }
}

/** The topics a wire's connect() listens for and sends, per side. */
export function scanWireTopics(code: string): WireTopics {
  const found = calls(code, 'fromA|toB|fromB|toA')
  const of = (method: string) => uniq(found.flatMap((c) => (c.method === method && c.topic ? [c.topic] : [])))
  return {
    fromA: of('fromA'),
    toB: of('toB'),
    fromB: of('fromB'),
    toA: of('toA'),
    dynamic: found.some((c) => c.topic === null)
  }
}

/**
 * Topic-level mismatches between a wire and one endpoint: what the wire waits for that
 * the widget never emits, and what it sends that the widget never listens for.
 *
 * Only ever reported against a widget whose topic list is COMPLETE (no computed topic
 * names) and non-empty — an endpoint that does not speak the bus at all is a different,
 * coarser advisory, and a computed topic could be anything.
 */
export function topicMismatches(
  wire: { listens: string[], sends: string[] },
  widget: BusTopics
): { notEmitted: string[], notHeard: string[] } {
  const notEmitted = widget.emits.length && !widget.dynamicEmit
    ? wire.listens.filter((t) => !widget.emits.includes(t))
    : []
  const notHeard = widget.reacts.length && !widget.dynamicReact
    ? wire.sends.filter((t) => !widget.reacts.includes(t))
    : []
  return { notEmitted, notHeard }
}

/** Above this, an endpoint is shown to the wire generator as excerpts, not whole. */
export const WIRE_SOURCE_BUDGET = 60_000
/** Lines of context kept on each side of a bus call in an excerpt. */
const EXCERPT_CONTEXT = 12

const BUS_CALL = /\bctx\s*\??\.\s*(?:emit|on)\s*\(/

/**
 * One endpoint's source as the wire generator should see it.
 *
 * Every frontend `.js` file, each under a `// file:` header so the model can tell the
 * modules apart. Over WIRE_SOURCE_BUDGET, only the files that touch the bus, cut down to
 * the lines around each call (merged where they overlap) and led by the topic summary —
 * enough to see each topic and the payload it carries.
 */
export function wireSource(version: VersionLike | null | undefined): string {
  const files = versionFiles(version).filter((f) => f.path.endsWith('.js') && isFrontendPath(f.path) && f.code.trim())
  const whole = files.map((f) => `// file: ${f.path}\n${f.code}`).join('\n\n')
  if (whole.length <= WIRE_SOURCE_BUDGET) return whole

  const topics = scanBusTopics(files.map((f) => f.code).join('\n'))
  const parts: string[] = [
    `// Excerpt: this widget is ${whole.length} characters across ${files.length} files, so only the code around its bus calls is shown.`,
    `// emits: ${topics.emits.join(', ') || (topics.emitsAny ? '(computed topic names)' : 'nothing')}`,
    `// listens for: ${topics.reacts.join(', ') || (topics.reactsAny ? '(computed topic names)' : 'nothing')}`
  ]
  let used = parts.join('\n').length
  for (const f of files) {
    const lines = f.code.split('\n')
    const blank = withoutComments(f.code).split('\n')
    const ranges: [number, number][] = []
    blank.forEach((line, i) => {
      if (!BUS_CALL.test(line)) return
      const from = Math.max(0, i - EXCERPT_CONTEXT)
      const to = Math.min(lines.length - 1, i + EXCERPT_CONTEXT)
      const last = ranges[ranges.length - 1]
      if (last && from <= last[1] + 1) last[1] = Math.max(last[1], to)
      else ranges.push([from, to])
    })
    if (!ranges.length) continue
    const body = ranges
      .map(([from, to]) => `// lines ${from + 1}-${to + 1}\n${lines.slice(from, to + 1).join('\n')}`)
      .join('\n// …\n')
    const chunk = `\n\n// file: ${f.path}\n${body}`
    if (used + chunk.length > WIRE_SOURCE_BUDGET) {
      parts.push(`\n\n// file: ${f.path} — omitted (budget)`)
      continue
    }
    parts.push(chunk)
    used += chunk.length
  }
  return parts.join('')
}
