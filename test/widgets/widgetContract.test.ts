// @vitest-environment node
//
// shared/widget-contract/widget-contract.schema.json is the language-neutral spec of the
// host <-> widget sandbox wire protocol. The web host (useWidgetBridge, LinksRuntime) and
// the native desktop host (desktop/, Rust types generated from the same schema) both
// speak it, so a message the sandbox starts sending, a field it adds, or a method it
// grows must land in the schema too — otherwise the desktop host rejects what the web
// host accepts. These checks tie the schema to the code that actually sends and receives:
// the sandbox runtime (SANDBOX_SRCDOC) and the web host's inbound union.

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { parseBridgeMessage, type BridgeMessageType } from '~/widgets/bridgeMessages'
import { SANDBOX_SRCDOC } from '~/widgets/sandbox'
import { BRIDGE_LISTENERS_SRC } from '~/widgets/sandbox/bridgeListeners'
import { buildContractTypes, CONTRACT_SCHEMA_PATH, CONTRACT_TYPES_PATH } from '~~/scripts/gen-widget-contract.mjs'
import type { InboundMessage } from '~~/shared/widget-contract/generated'

interface Def {
  oneOf?: { $ref: string }[]
  properties?: Record<string, { enum?: unknown[] }>
  required?: string[]
  enum?: string[]
}

const schema = JSON.parse(readFileSync(CONTRACT_SCHEMA_PATH, 'utf8')) as { definitions: Record<string, Def> }
const defs = schema.definitions

const refName = (ref: string) => ref.replace('#/definitions/', '')
/** The message definitions a direction's union admits, keyed by their `type`. A message's
 *  `type` is a single-value enum (see the schema's $comment for why not `const`). */
function union(name: string): Map<string, Def> {
  const out = new Map<string, Def>()
  for (const { $ref } of defs[name]!.oneOf!) {
    const def = defs[refName($ref)]!
    const kinds = def.properties?.type?.enum ?? []
    if (kinds.length !== 1) throw new Error(`${refName($ref)}: \`type\` must be a single-value enum`)
    out.set(String(kinds[0]), def)
  }
  return out
}

const inbound = union('InboundMessage')
const outbound = union('OutboundMessage')
const linkInbound = union('LinkInboundMessage')
const linkOutbound = union('LinkOutboundMessage')
const anyInbound = new Map([...inbound, ...linkInbound])

const fixtureDir = fileURLToPath(new URL('../../shared/widget-contract/fixtures/', import.meta.url))
interface Fixture { dir: 'in' | 'out' | 'link-in' | 'link-out'; level?: 'envelope' | 'payload'; why?: string; msg: unknown }
const readJsonl = (file: string): Fixture[] =>
  readFileSync(fixtureDir + file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l) as Fixture)

// ── Scanning the sandbox runtime's own source ───────────────────────────────────────

/** The text between the brace at `open` and its match, skipping strings and // comments. */
function braceBody(src: string, open: number): string {
  let depth = 0
  let quote: string | null = null
  for (let i = open; i < src.length; i++) {
    const c = src[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '/' && src[i + 1] === '/') {
      i = src.indexOf('\n', i)
      if (i < 0) break
      continue
    }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '{' || c === '(' || c === '[') depth++
    else if (c === '}' || c === ')' || c === ']') {
      depth--
      if (depth === 0) return src.slice(open + 1, i)
    }
  }
  throw new Error(`unbalanced literal at ${open}`)
}

/** The property names of an object-literal body (`a, b: 1, c: f(x, y)` -> a, b, c). */
function literalKeys(body: string): string[] {
  const segments: string[] = []
  let depth = 0
  let quote: string | null = null
  let start = 0
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!
    if (quote) {
      if (c === '\\') i++
      else if (c === quote) quote = null
      continue
    }
    if (c === '/' && body[i + 1] === '/') {
      const nl = body.indexOf('\n', i)
      i = nl < 0 ? body.length : nl
      continue
    }
    if (c === '"' || c === "'" || c === '`') quote = c
    else if (c === '{' || c === '(' || c === '[') depth++
    else if (c === '}' || c === ')' || c === ']') depth--
    else if (c === ',' && depth === 0) {
      segments.push(body.slice(start, i))
      start = i + 1
    }
  }
  segments.push(body.slice(start))
  return segments
    .map((s) => s.replace(/\/\/[^\n]*/g, '').trim())
    .map((s) => /^([A-Za-z_$][\w$]*)/.exec(s)?.[1])
    .filter((k): k is string => !!k)
}

interface Send { type: string; keys: string[] }
/** Every message the sandbox runtime posts up to the host, with the fields it sets. */
function sandboxSends(): Send[] {
  const sends: Send[] = []
  for (const m of SANDBOX_SRCDOC.matchAll(/postMessage\(\{\s*__nexow:\s*true,\s*type:\s*'([^']+)'/g)) {
    const open = SANDBOX_SRCDOC.indexOf('{', m.index)
    sends.push({ type: m[1]!, keys: literalKeys(braceBody(SANDBOX_SRCDOC, open)) })
  }
  // appRpc(type, fields) adds __nexow, type and reqId around the fields it is given.
  for (const m of SANDBOX_SRCDOC.matchAll(/appRpc\('([^']+)',\s*\{/g)) {
    const open = m.index + m[0].length - 1
    sends.push({ type: m[1]!, keys: ['__nexow', 'type', 'reqId', ...literalKeys(braceBody(SANDBOX_SRCDOC, open))] })
  }
  return sends
}

const capture = (re: RegExp, src = SANDBOX_SRCDOC) => new Set([...src.matchAll(re)].map((m) => m[1]!))

// ── The checks ──────────────────────────────────────────────────────────────────────

type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false
// Compile-time: the schema's inbound union and the web host's BridgeMessage union name
// exactly the same message types. `bun run typecheck` fails here on drift.
const inboundTypesMatch: Equals<InboundMessage['type'], BridgeMessageType> = true

describe('widget contract schema', () => {
  it('generated.ts is up to date — run `bun run gen:contract`', () => {
    expect(readFileSync(CONTRACT_TYPES_PATH, 'utf8')).toBe(buildContractTypes())
  })

  it('names the same inbound types as the web host, and the host accepts every one', () => {
    expect(inboundTypesMatch).toBe(true)
    for (const type of inbound.keys()) {
      expect(parseBridgeMessage({ __nexow: true, type }), type).not.toBeNull()
    }
  })

  it('covers every message the sandbox runtime sends, with exactly the fields it sets', () => {
    const sends = sandboxSends()
    // A floor, so a broken scan cannot pass vacuously.
    expect(sends.length).toBeGreaterThan(30)
    for (const { type, keys } of sends) {
      const def = anyInbound.get(type)
      expect(def, `the sandbox sends '${type}', which the schema does not define`).toBeDefined()
      const props = new Set(['__nexow', ...Object.keys(def!.properties ?? {})])
      for (const k of keys) expect(props.has(k), `'${type}' carries '${k}', missing from the schema`).toBe(true)
      for (const r of def!.required ?? []) expect(keys, `'${type}' is sent without required '${r}'`).toContain(r)
    }
  })

  it('lists every message type the sandbox listens for as an outbound message', () => {
    const listened = capture(/m\.type === '([^']+)'/g, BRIDGE_LISTENERS_SRC)
    const schemaOut = new Set([...outbound.keys(), ...linkOutbound.keys()])
    expect([...listened].sort()).toEqual([...schemaOut].sort())
  })

  it.each([
    ['DataMethod', /\brequest\('(\w+)'/g],
    ['EmbedMethod', /embedRequest\('(\w+)'/g],
    ['StoreMethod', /storeRequest\('(\w+)'/g],
    ['FilesMethod', /filesRequest\('(\w+)'/g],
    ['GlanceMethod', /glanceRequest\('(\w+)'/g],
    ['UsageMethod', /usageRequest\('(\w+)'/g],
    ['ScoresMethod', /scoresRequest\('(\w+)'/g],
    ['ApiMethod', /apiRequest\('(\w+)'/g],
    ['RoomMethod', /roomRequest\('(\w+)'/g],
    ['WalletMethod', /walletRequest\('(\w+)'/g],
    ['AppMethod', /appRpc\('app:request',\s*\{\s*method:\s*'(\w+)'/g],
    ['PersistenceMethod', /persistenceRequest\('(\w+)'/g]
  ])('%s enumerates exactly the methods the sandbox calls', (name, re) => {
    const called = capture(re)
    expect(called.size, `no ${name} calls found — the scan pattern is stale`).toBeGreaterThan(0)
    expect([...called].sort()).toEqual([...defs[name]!.enum!].sort())
  })

  it('every valid fixture names a message of its direction and carries its required fields', () => {
    const unions = { in: inbound, out: outbound, 'link-in': linkInbound, 'link-out': linkOutbound }
    const seen = new Set<string>()
    for (const { dir, msg } of readJsonl('messages.jsonl')) {
      const m = msg as Record<string, unknown>
      expect(m.__nexow).toBe(true)
      const def = unions[dir].get(String(m.type))
      expect(def, `${dir} fixture of unknown type '${String(m.type)}'`).toBeDefined()
      for (const r of def!.required ?? []) expect(m, `${dir} '${String(m.type)}' fixture lacks '${r}'`).toHaveProperty(r)
      seen.add(`${dir}:${String(m.type)}`)
    }
    // Every message type has at least one fixture, so the Rust side parses all of them.
    for (const [dir, u] of Object.entries(unions)) for (const t of u.keys()) expect(seen, `${dir}:${t}`).toContain(`${dir}:${t}`)
  })

  it('the web host accepts the valid inbound fixtures and rejects the envelope-invalid ones', () => {
    for (const { dir, msg } of readJsonl('messages.jsonl')) {
      if (dir === 'in') expect(parseBridgeMessage(msg), JSON.stringify(msg)).not.toBeNull()
    }
    const invalid = readJsonl('invalid.jsonl').filter((f) => f.dir === 'in' && f.level === 'envelope')
    expect(invalid.length).toBeGreaterThan(0)
    for (const { why, msg } of invalid) expect(parseBridgeMessage(msg), why).toBeNull()
  })
})
