// Generates shared/widget-contract/generated.ts — TypeScript types for the host <->
// widget sandbox wire protocol — from shared/widget-contract/widget-contract.schema.json.
//
// The schema is the language-neutral source of truth: the native desktop app
// (desktop/crates/contract) generates its Rust types from the same file. This
// generator covers only the JSON Schema subset that file uses and THROWS on any
// other keyword, so a schema edit can never be silently half-translated. Checked in
// rather than built so vitest, `nuxt typecheck` and the dev server all read the same
// file; test/widgets/widgetContract.test.ts fails when it is stale. Regenerate after
// editing the schema:
//
//   bun run gen:contract

import { readFileSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

export const CONTRACT_SCHEMA_PATH = fileURLToPath(new URL('../shared/widget-contract/widget-contract.schema.json', import.meta.url))
export const CONTRACT_TYPES_PATH = fileURLToPath(new URL('../shared/widget-contract/generated.ts', import.meta.url))

const HEADER = `// GENERATED from shared/widget-contract/widget-contract.schema.json by
// scripts/gen-widget-contract.mjs. Do not edit: change the schema, then run
// \`bun run gen:contract\`. The desktop app's Rust types come from the same schema.
`

/** Keywords this generator understands. Anything else in the schema is an error. */
const KNOWN = new Set([
  '$schema', '$comment', 'title', 'description', 'definitions',
  '$ref', 'const', 'enum', 'oneOf', 'type', 'properties', 'required', 'additionalProperties', 'items',
  'x-nexow-binary'
])

const PRIMITIVE = { string: 'string', number: 'number', integer: 'number', boolean: 'boolean', null: 'null' }
const IDENT = /^[A-Za-z_$][A-Za-z0-9_$]*$/

function check(schema, at) {
  if (schema === true || schema === false) throw new Error(`${at}: boolean schemas are not supported`)
  for (const k of Object.keys(schema)) if (!KNOWN.has(k)) throw new Error(`${at}: unsupported keyword "${k}"`)
}

function literal(v) {
  return typeof v === 'string' ? `'${v.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'` : JSON.stringify(v)
}

function doc(text, indent) {
  if (!text) return ''
  const lines = String(text).split('\n')
  return lines.length === 1 && lines[0].length < 100
    ? `${indent}/** ${lines[0]} */\n`
    : `${indent}/**\n${lines.map((l) => `${indent} * ${l}`).join('\n')}\n${indent} */\n`
}

function union(parts) {
  const uniq = [...new Set(parts)]
  return uniq.length === 1 ? uniq[0] : uniq.join(' | ')
}

/** The TS type expression for one schema, at `indent` (the indent of the line it sits on). */
function typeOf(schema, at, indent) {
  check(schema, at)
  if (schema.$ref) {
    const m = /^#\/definitions\/([A-Za-z0-9]+)$/.exec(schema.$ref)
    if (!m) throw new Error(`${at}: only local #/definitions/* refs are supported (got ${schema.$ref})`)
    return m[1]
  }
  if ('const' in schema) return literal(schema.const)
  if (schema.enum) return union(schema.enum.map(literal))
  if (schema.oneOf) return union(schema.oneOf.map((s, i) => typeOf(s, `${at}.oneOf[${i}]`, indent)))
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type]
  if (types.length === 0) return 'unknown'
  return union(types.map((t) => {
    if (t in PRIMITIVE) return PRIMITIVE[t]
    if (t === 'array') return schema.items ? `${wrap(typeOf(schema.items, `${at}.items`, indent))}[]` : 'unknown[]'
    if (t === 'object') return objectType(schema, at, indent)
    throw new Error(`${at}: unsupported type "${t}"`)
  }))
}

function wrap(t) {
  return /[|&]/.test(t) ? `(${t})` : t
}

function objectType(schema, at, indent) {
  const props = schema.properties ?? {}
  const keys = Object.keys(props)
  const extra = schema.additionalProperties
  if (keys.length === 0) {
    return extra && typeof extra === 'object'
      ? `Record<string, ${typeOf(extra, `${at}.additionalProperties`, indent)}>`
      : 'Record<string, unknown>'
  }
  return `{\n${members(schema, at, `${indent}  `)}${indent}}`
}

function members(schema, at, indent) {
  const required = new Set(schema.required ?? [])
  for (const r of required) if (!(r in (schema.properties ?? {}))) throw new Error(`${at}: required "${r}" has no property`)
  let out = ''
  for (const [name, prop] of Object.entries(schema.properties ?? {})) {
    const key = IDENT.test(name) ? name : literal(name)
    out += doc(prop.description, indent)
    out += `${indent}${key}${required.has(name) ? '' : '?'}: ${typeOf(prop, `${at}.${name}`, indent)}\n`
  }
  return out
}

/** One exported declaration: an interface for an object with properties, a type alias otherwise. */
function declaration(name, schema) {
  check(schema, name)
  const head = doc(schema.description, '')
  const isInterface = schema.type === 'object' && schema.properties && Object.keys(schema.properties).length > 0
  if (isInterface) return `${head}export interface ${name} {\n${members(schema, name, '  ')}}\n`
  const type = typeOf(schema, name, '')
  // A long top-level union (the message unions, DataMethod) reads one member per line.
  const parts = type.split(' | ')
  return type.length > 100 && !type.includes('\n')
    ? `${head}export type ${name} =\n${parts.map((p) => `  | ${p}`).join('\n')}\n`
    : `${head}export type ${name} = ${type}\n`
}

/** The module text the generator writes, from the current schema. */
export function buildContractTypes() {
  const schema = JSON.parse(readFileSync(CONTRACT_SCHEMA_PATH, 'utf8'))
  const { definitions = {}, ...root } = schema
  if (!root.title) throw new Error('schema root needs a title (the envelope type name)')
  const blocks = [declaration(root.title, root)]
  for (const [name, def] of Object.entries(definitions)) blocks.push(declaration(name, def))
  return `${HEADER}\n${blocks.join('\n')}`
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  writeFileSync(CONTRACT_TYPES_PATH, buildContractTypes())
  console.log(`wrote ${CONTRACT_TYPES_PATH}`)
}
