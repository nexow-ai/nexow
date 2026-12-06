// WIDGET APIs — the declarative contract a widget publishes as HTTP endpoints.
//
// A widget stops being only a piece of UI here. Its author declares CONTROLLERS,
// each holding ENDPOINTS, and each endpoint is served at
//
//     /<username>/api/widgets/<apiSlug>/<controller>/<endpoint>
//
// GET to read, POST to write or act. Reads may execute against the AUTHOR'S
// vaulted connector credentials, so a consumer who holds no key at that venue
// still sees the derived data — which is the point: the private half of a
// provider stays private, and only the shape the author chose to publish leaves.
//
// This module is the whole contract, and it is PURE — no Vue, no Nuxt, no I/O.
// Four consumers share it so none of them can disagree with the others:
//
//   * the Public API section (app/components/widgets/PublicApiSection.vue) — renders the spec
//   * the codegen verifier (app/codegen/…)              — validates what the AI wrote
//   * the Nitro executor (server/utils/widgetApi/…)     — runs it
//   * the publish path (app/widgets/apiPublish.ts)      — freezes it into rows
//
// ─────────────────────────────────────────────────────────────────────────────
// WHY A DECLARATIVE SPEC AND NOT CODE
//
// There is no server-side eval anywhere in this repo and there cannot be: the
// Cloudflare Workers runtime blocks `eval`/`new Function`, which is why bots run
// bundled processors (app/widgets/apps/processors.ts) rather than authored JS. A widget's
// API handler is in exactly that position — authored by an LLM, executed on our
// infrastructure, under the author's credentials — so it is a SPEC the server
// interprets, never a program the server runs.
//
// That constraint turns out to be the security design rather than a limitation
// on it. Because a handler is a fixed list of typed steps over a closed set of
// operations, every question an auditor would want to ask is answerable by
// READING the spec: which venues it touches, whether it writes, what it can
// return, how much it can cost. None of those are decidable about code.
//
// ─────────────────────────────────────────────────────────────────────────────
// THE FOUR RULES
//
//   1. NO STEP INVENTS REACH. `venue` may only call a method on the publishable
//      whitelist (dataSignature.ts) — the same list that governs data feeds, so
//      `order`, `account`, `positions`, `upsert` and `delete` are unreachable
//      from an HTTP endpoint by construction rather than by review. `http` may
//      only reach a public https host, through the same SSRF boundary
//      (server/utils/openHttp.ts) that ctx.data.http() uses, and never this
//      app's own origin (see SELF_ORIGIN in the executor: an endpoint that could
//      call another endpoint is an amplifier and a recursion).
//
//   2. EVERY VALUE IS EITHER A LITERAL OR A REF. There is no expression
//      evaluator, no string interpolation, no template language — the three
//      places a value can come from are a constant the author wrote, a path into
//      the request, or a path into an earlier step's output. String
//      concatenation is a named op with its own bounds, not an operator, because
//      an interpolation syntax is how a query language becomes an injection
//      surface.
//
//   3. EVERYTHING IS BOUNDED BEFORE IT RUNS. Steps per handler, ops per
//      transform, rows per read, bytes per response, endpoints per widget: all
//      capped here, checked by validateApiSpec(), and re-checked by SQL
//      constraints at publish. A spec that passes validation cannot ask for an
//      unbounded amount of anything.
//
//   4. THE TIER IS ON THE ENDPOINT, NOT THE HANDLER. Whether a caller may run an
//      endpoint is decided before a single step executes, from the endpoint row
//      alone. No step can read the caller's identity into a place that widens
//      what it may do — `caller` is available to steps as DATA (so a POST can
//      stamp who wrote a row) and never as authority.
//
// Related: docs/widget-apis.md, docs/profile-data-apis.md (the GET-only
// predecessor this generalizes), app/widgets/dataSignature.ts.

import {
  isPublishableDataMethod,
  opaqueParamsFor,
  scalarParamsFor,
  type PublishableDataMethod
} from '~/widgets/dataSignature'
import {
  MAX_CONTROLLERS,
  MAX_ENDPOINTS_PER_CONTROLLER,
  MAX_ENDPOINTS,
  MAX_STEPS,
  MAX_TRANSFORM_OPS,
  MAX_PARAMS,
  MAX_ENUM_VALUES,
  MAX_QUERY_ROWS,
  MAX_REF_DEPTH,
  MAX_LITERAL_CHARS,
  MIN_TTL_SECONDS,
  MAX_TTL_SECONDS,
  API_AUTH_TIERS,
  type WidgetApiAuth,
  effectiveAuth,
  isAuthTier,
  API_AUDIENCES,
  isRef,
  parseRefPath,
  API_PARAM_TYPES,
  type WidgetApiParam,
  COMPARISONS,
  TRANSFORM_OPS,
  type ApiTransformKind,
  STEP_OPS,
  type ApiStepOp,
  type WidgetApiStep,
  type WidgetApiEndpoint,
  type WidgetApiSpec
} from './apiSpecLanguage'

export * from './apiSpecLanguage'

// ─────────────────────────────────────────────────────────────────────────────
// Validation. The single gate: nothing reaches storage or the executor without
// passing this, and it is deliberately total — it never throws, it reports.
// ─────────────────────────────────────────────────────────────────────────────

export interface ApiSpecIssue {
  /** Dotted location in the spec, e.g. `controllers.0.endpoints.2.steps.1`. */
  at: string
  message: string
}

export interface ApiSpecValidation {
  ok: boolean
  issues: ApiSpecIssue[]
  /** Present only when ok — the spec, narrowed and normalized. */
  spec?: WidgetApiSpec
}

const NAME_RE = /^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$/
const BIND_RE = /^[A-Za-z_][A-Za-z0-9_]{0,31}$/
const FIELD_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/
const TAG_RE = /^[a-z][a-z0-9_]{0,23}$/
/** Same rule as the widget_api_records.collection CHECK (0148). Exported for the Data
 *  tab's route, which takes a collection name from a request. */
export const RECORD_COLLECTION_RE = /^[a-z0-9]([a-z0-9_-]{0,46}[a-z0-9])?$/

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v)
}

/** Validate a value slot: a ref (path-checked) or a bounded literal. */
function checkValue(value: unknown, at: string, issues: ApiSpecIssue[], depth = 0): void {
  if (isRef(value)) {
    if (!parseRefPath(value.$ref)) {
      issues.push({ at, message: `'${value.$ref}' is not a valid reference (roots: input, steps, caller, now)` })
    }
    return
  }
  if (value === null || typeof value === 'boolean') return
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) issues.push({ at, message: 'numbers must be finite' })
    return
  }
  if (typeof value === 'string') {
    if (value.length > MAX_LITERAL_CHARS) {
      issues.push({ at, message: `string literal is longer than ${MAX_LITERAL_CHARS} characters` })
    }
    return
  }
  if (depth >= MAX_REF_DEPTH) {
    issues.push({ at, message: 'literal is nested too deeply' })
    return
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => checkValue(v, `${at}.${i}`, issues, depth + 1))
    return
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) checkValue(v, `${at}.${k}`, issues, depth + 1)
    return
  }
  issues.push({ at, message: 'value must be a JSON literal or a { $ref } reference' })
}

function checkPredicates(where: unknown, at: string, issues: ApiSpecIssue[]): void {
  if (!Array.isArray(where)) {
    issues.push({ at, message: 'where must be a list of predicates' })
    return
  }
  if (where.length > MAX_TRANSFORM_OPS) {
    issues.push({ at, message: `at most ${MAX_TRANSFORM_OPS} predicates` })
  }
  where.forEach((p, i) => {
    const loc = `${at}.${i}`
    if (!isPlainObject(p)) {
      issues.push({ at: loc, message: 'predicate must be an object' })
      return
    }
    if (typeof p.field !== 'string' || !FIELD_RE.test(p.field)) {
      issues.push({ at: loc, message: 'predicate needs a field name' })
    }
    if (typeof p.op !== 'string' || !(COMPARISONS as readonly string[]).includes(p.op)) {
      issues.push({ at: loc, message: `unknown comparison '${String(p.op)}'` })
    }
    if (p.op !== 'exists') checkValue(p.value, `${loc}.value`, issues)
  })
}

function checkPipeline(pipeline: unknown, at: string, issues: ApiSpecIssue[]): void {
  if (!Array.isArray(pipeline)) {
    issues.push({ at, message: 'pipeline must be a list' })
    return
  }
  if (pipeline.length > MAX_TRANSFORM_OPS) {
    issues.push({ at, message: `a pipeline may hold at most ${MAX_TRANSFORM_OPS} operations` })
  }
  pipeline.forEach((raw, i) => {
    const loc = `${at}.${i}`
    if (!isPlainObject(raw)) {
      issues.push({ at: loc, message: 'operation must be an object' })
      return
    }
    const op = raw.op
    if (typeof op !== 'string' || !(TRANSFORM_OPS as readonly string[]).includes(op)) {
      issues.push({ at: loc, message: `unknown transform '${String(op)}'` })
      return
    }
    switch (op as ApiTransformKind) {
      case 'pick':
        if (!Array.isArray(raw.fields) || !raw.fields.length) {
          issues.push({ at: loc, message: 'pick needs a non-empty fields list' })
        } else if (raw.fields.some((f) => typeof f !== 'string' || !FIELD_RE.test(f))) {
          issues.push({ at: loc, message: 'pick fields must be plain field names' })
        }
        break
      case 'rename':
        for (const key of ['from', 'to'] as const) {
          if (typeof raw[key] !== 'string' || !FIELD_RE.test(raw[key] as string)) {
            issues.push({ at: loc, message: `rename needs a valid '${key}' field name` })
          }
        }
        break
      case 'compute':
        if (typeof raw.field !== 'string' || !FIELD_RE.test(raw.field)) {
          issues.push({ at: loc, message: 'compute needs a field name' })
        }
        checkValue(raw.value, `${loc}.value`, issues)
        break
      case 'filter':
        checkPredicates(raw.where, `${loc}.where`, issues)
        break
      case 'sort':
        if (typeof raw.by !== 'string' || !FIELD_RE.test(raw.by)) {
          issues.push({ at: loc, message: 'sort needs a field name' })
        }
        if (raw.dir !== undefined && raw.dir !== 'asc' && raw.dir !== 'desc') {
          issues.push({ at: loc, message: "sort dir must be 'asc' or 'desc'" })
        }
        break
      case 'limit':
        if (typeof raw.count !== 'number' || !Number.isInteger(raw.count) || raw.count < 1 || raw.count > MAX_QUERY_ROWS) {
          issues.push({ at: loc, message: `limit count must be 1..${MAX_QUERY_ROWS}` })
        }
        break
      case 'slice':
        if (typeof raw.start !== 'number' || !Number.isInteger(raw.start) || raw.start < 0) {
          issues.push({ at: loc, message: 'slice start must be a non-negative integer' })
        }
        if (raw.end !== undefined && (typeof raw.end !== 'number' || !Number.isInteger(raw.end))) {
          issues.push({ at: loc, message: 'slice end must be an integer' })
        }
        break
      case 'sum':
      case 'avg':
      case 'min':
      case 'max':
        if (typeof raw.field !== 'string' || !FIELD_RE.test(raw.field)) {
          issues.push({ at: loc, message: `${op} needs a field name` })
        }
        break
      case 'unique':
        if (raw.field !== undefined && (typeof raw.field !== 'string' || !FIELD_RE.test(raw.field))) {
          issues.push({ at: loc, message: 'unique field must be a field name' })
        }
        break
      case 'wrap':
        if (typeof raw.field !== 'string' || !FIELD_RE.test(raw.field)) {
          issues.push({ at: loc, message: 'wrap needs a field name' })
        }
        break
      case 'concat':
        if (!Array.isArray(raw.parts) || !raw.parts.length) {
          issues.push({ at: loc, message: 'concat needs parts' })
        } else {
          if (raw.parts.length > MAX_TRANSFORM_OPS) {
            issues.push({ at: loc, message: `concat takes at most ${MAX_TRANSFORM_OPS} parts` })
          }
          raw.parts.forEach((p, j) => checkValue(p, `${loc}.parts.${j}`, issues))
        }
        if (raw.separator !== undefined && typeof raw.separator !== 'string') {
          issues.push({ at: loc, message: 'concat separator must be a string' })
        }
        break
      // first/last/count/flatten take no arguments.
      default:
        break
    }
  })
}

/**
 * What a venue step may pass to the owner's credential.
 *
 * THIS IS THE MOST IMPORTANT RULE IN THIS FILE. A venue step spends the
 * author's key on a stranger's request, so the request must not be able to
 * choose WHAT is asked — only which of a set of questions the author already
 * approved. Three refusals do that:
 *
 *   1. ONLY THE METHOD'S OWN PARAMS. A key the method does not declare is
 *      refused rather than forwarded, so a spec cannot smuggle an argument past
 *      the adapter's expected surface.
 *
 *   2. OPAQUE PARAMS MUST BE LITERALS. `sql`, `vector`, `filter`, `params`,
 *      `ids`, `spreadsheet` are the ones that cannot be enumerated — a SQL
 *      string has no finite value set. dataSignature.ts already refuses to put
 *      them in a URL for feeds; here they may not come from the request at all.
 *      Without this, `params: { sql: { $ref: 'input.sql' } }` on a public GET is
 *      `curl '…/db/run?sql=SELECT * FROM customers'` against the author's
 *      database, on the author's credential, by anyone.
 *
 *   3. A SCALAR PARAM FROM THE REQUEST MUST BE ENUMERATED. `venueGet`'s `path`
 *      is a scalar; unenumerated it is an authenticated arbitrary-path client
 *      against the author's broker (`?path=/v3/accounts/<id>/transactions`).
 *      Requiring an enum is the same instrument 0132 uses — the author widens a
 *      recorded call into the set of calls they are willing to publish, and
 *      nothing outside that set is reachable.
 *
 * Refs to `steps.*`, `caller.*` and `now` are refused in a venue param too: a
 * step's output can carry request data (an http body, a stored record), so
 * allowing it would launder rule 3 through one indirection.
 */
function checkVenueParams(
  method: PublishableDataMethod,
  params: Record<string, unknown>,
  at: string,
  issues: ApiSpecIssue[],
  declaredParams: Map<string, WidgetApiParam>
): void {
  const scalars = new Set(scalarParamsFor(method))
  const opaque = new Set(opaqueParamsFor(method))

  for (const [key, value] of Object.entries(params)) {
    const loc = `${at}.${key}`
    if (!scalars.has(key) && !opaque.has(key)) {
      issues.push({ at: loc, message: `'${key}' is not a parameter of ${method}` })
      continue
    }

    if (!isRef(value)) {
      // A literal is always fine: it is the author's own constant.
      checkValue(value, loc, issues)
      continue
    }

    const path = parseRefPath(value.$ref)
    if (!path) {
      issues.push({ at: loc, message: `'${value.$ref}' is not a valid reference` })
      continue
    }
    if (opaque.has(key)) {
      issues.push({
        at: loc,
        message: `'${key}' must be a fixed value — it cannot be taken from the request`
      })
      continue
    }
    if (path[0] !== 'input') {
      issues.push({
        at: loc,
        message: `'${key}' may only come from a declared parameter, not from ${path[0]}`
      })
      continue
    }
    const name = path[1]
    const declared = name ? declaredParams.get(name) : undefined
    if (!declared) {
      issues.push({ at: loc, message: `'${value.$ref}' names an undeclared parameter` })
      continue
    }
    if (!declared.enum?.length) {
      issues.push({
        at: loc,
        message: `'${name}' reaches a data provider using your key, so it must list the values it accepts`
      })
    }
  }
}

/**
 * Validate one step, and report which binding name it introduces.
 *
 * `bound` is the set of step names already in scope — a ref to a LATER step is
 * rejected here rather than resolving to undefined at request time, so a spec
 * whose steps are in the wrong order fails at publish, where the author can see
 * it, instead of on a stranger's request.
 */
function checkStep(
  raw: unknown,
  at: string,
  issues: ApiSpecIssue[],
  bound: Set<string>,
  endpointAuth: WidgetApiAuth,
  declaredParams: Map<string, WidgetApiParam>
): string | null {
  if (!isPlainObject(raw)) {
    issues.push({ at, message: 'step must be an object' })
    return null
  }
  const op = raw.op
  if (typeof op !== 'string' || !(STEP_OPS as readonly string[]).includes(op)) {
    issues.push({ at, message: `unknown step '${String(op)}'` })
    return null
  }
  const as = raw.as
  if (typeof as !== 'string' || !BIND_RE.test(as)) {
    issues.push({ at, message: "step needs an 'as' name (letters, digits, underscore)" })
    return null
  }
  if (bound.has(as)) {
    issues.push({ at, message: `'${as}' is already bound by an earlier step` })
  }

  // Refs may only look BACKWARD. Checked by walking the step's values with the
  // set of names bound so far.
  const checkBackwardRefs = (value: unknown, loc: string): void => {
    if (isRef(value)) {
      const path = parseRefPath(value.$ref)
      if (!path) {
        issues.push({ at: loc, message: `'${value.$ref}' is not a valid reference` })
        return
      }
      if (path[0] === 'steps') {
        const name = path[1]
        if (!name) {
          issues.push({ at: loc, message: 'steps reference needs a step name' })
        } else if (!bound.has(name)) {
          issues.push({ at: loc, message: `step '${name}' is not defined before this one` })
        }
      }
      return
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => checkBackwardRefs(v, `${loc}.${i}`))
      return
    }
    if (isPlainObject(value)) {
      for (const [k, v] of Object.entries(value)) checkBackwardRefs(v, `${loc}.${k}`)
    }
  }

  switch (op as ApiStepOp) {
    case 'venue': {
      const method = typeof raw.method === 'string' && isPublishableDataMethod(raw.method)
        ? raw.method
        : null
      if (!method) {
        issues.push({
          at,
          message: `'${String(raw.method)}' cannot be published — only reads that are safe to share may back an endpoint`
        })
      }
      if (typeof raw.venue !== 'string' || !raw.venue.trim()) {
        issues.push({ at, message: 'venue step needs a venue id' })
      }
      if (raw.connection !== undefined && (typeof raw.connection !== 'string' || !raw.connection.trim())) {
        issues.push({ at, message: 'connection must be a connection id' })
      }
      if (raw.params !== undefined && method) {
        if (!isPlainObject(raw.params)) {
          issues.push({ at: `${at}.params`, message: 'params must be an object' })
        } else {
          checkVenueParams(method, raw.params, `${at}.params`, issues, declaredParams)
        }
      }
      break
    }
    case 'http': {
      // A LITERAL. See ApiHttpStep — a ref here is an open proxy.
      if (typeof raw.url !== 'string' || !raw.url.trim()) {
        issues.push({ at: `${at}.url`, message: 'http url must be a fixed https address, not a reference' })
      } else if (!/^https:\/\/[^\s]+$/i.test(raw.url)) {
        issues.push({ at: `${at}.url`, message: 'http url must be an absolute https address' })
      } else if (raw.url.length > MAX_LITERAL_CHARS) {
        issues.push({ at: `${at}.url`, message: 'http url is too long' })
      }
      if (raw.query !== undefined) {
        if (!isPlainObject(raw.query)) {
          issues.push({ at: `${at}.query`, message: 'query must be an object' })
        } else {
          for (const [k, v] of Object.entries(raw.query)) {
            if (!FIELD_RE.test(k)) {
              issues.push({ at: `${at}.query.${k}`, message: 'query keys must be plain names' })
            }
            checkValue(v, `${at}.query.${k}`, issues)
            checkBackwardRefs(v, `${at}.query.${k}`)
          }
        }
      }
      if (raw.method !== undefined && raw.method !== 'GET' && raw.method !== 'POST') {
        issues.push({ at, message: "http method must be 'GET' or 'POST'" })
      }
      if (raw.body !== undefined) {
        checkValue(raw.body, `${at}.body`, issues)
        checkBackwardRefs(raw.body, `${at}.body`)
      }
      if (raw.headers !== undefined) {
        if (!isPlainObject(raw.headers)) {
          issues.push({ at: `${at}.headers`, message: 'headers must be an object' })
        } else {
          for (const [k, v] of Object.entries(raw.headers)) {
            checkValue(v, `${at}.headers.${k}`, issues)
            checkBackwardRefs(v, `${at}.headers.${k}`)
          }
        }
      }
      if (raw.cacheSeconds !== undefined
        && (typeof raw.cacheSeconds !== 'number' || raw.cacheSeconds < 0 || raw.cacheSeconds > 300)) {
        issues.push({ at, message: 'http cacheSeconds must be 0..300' })
      }
      break
    }
    case 'records.query': {
      if (typeof raw.collection !== 'string' || !RECORD_COLLECTION_RE.test(raw.collection)) {
        issues.push({ at, message: 'records.query needs a collection name' })
      }
      if (raw.where !== undefined) {
        checkPredicates(raw.where, `${at}.where`, issues)
        checkBackwardRefs(raw.where, `${at}.where`)
      }
      if (raw.sort !== undefined) {
        if (!isPlainObject(raw.sort) || typeof raw.sort.by !== 'string' || !FIELD_RE.test(raw.sort.by)) {
          issues.push({ at: `${at}.sort`, message: 'sort needs a field name' })
        }
      }
      if (raw.limit !== undefined
        && (typeof raw.limit !== 'number' || !Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > MAX_QUERY_ROWS)) {
        issues.push({ at, message: `limit must be 1..${MAX_QUERY_ROWS}` })
      }
      if (raw.mine !== undefined && typeof raw.mine !== 'boolean') {
        issues.push({ at, message: 'mine must be a boolean' })
      }
      break
    }
    case 'records.put': {
      if (typeof raw.collection !== 'string' || !RECORD_COLLECTION_RE.test(raw.collection)) {
        issues.push({ at, message: 'records.put needs a collection name' })
      }
      if (raw.id !== undefined) {
        checkValue(raw.id, `${at}.id`, issues)
        checkBackwardRefs(raw.id, `${at}.id`)
      }
      if (raw.data === undefined) {
        issues.push({ at, message: 'records.put needs data' })
      } else {
        checkValue(raw.data, `${at}.data`, issues)
        checkBackwardRefs(raw.data, `${at}.data`)
      }
      break
    }
    case 'records.delete': {
      // Rule: destructive steps are owner-only. A public or user-tier endpoint
      // that deletes is not a setting anyone should be able to choose by
      // accident, and "the spec looked fine" is not a defence after the fact.
      if (endpointAuth !== 'owner') {
        issues.push({ at, message: 'records.delete may only appear on an owner-only endpoint' })
      }
      if (typeof raw.collection !== 'string' || !RECORD_COLLECTION_RE.test(raw.collection)) {
        issues.push({ at, message: 'records.delete needs a collection name' })
      }
      if (raw.id === undefined) {
        issues.push({ at, message: 'records.delete needs an id' })
      } else {
        checkValue(raw.id, `${at}.id`, issues)
        checkBackwardRefs(raw.id, `${at}.id`)
      }
      break
    }
    case 'transform': {
      if (raw.from === undefined) {
        issues.push({ at, message: 'transform needs a from value' })
      } else {
        checkValue(raw.from, `${at}.from`, issues)
        checkBackwardRefs(raw.from, `${at}.from`)
      }
      checkPipeline(raw.pipeline, `${at}.pipeline`, issues)
      checkBackwardRefs(raw.pipeline, `${at}.pipeline`)
      break
    }
  }

  return as
}

function checkParams(
  raw: unknown,
  at: string,
  issues: ApiSpecIssue[]
): Map<string, WidgetApiParam> {
  const names = new Map<string, WidgetApiParam>()
  if (raw === undefined) return names
  if (!Array.isArray(raw)) {
    issues.push({ at, message: 'params must be a list' })
    return names
  }
  if (raw.length > MAX_PARAMS) {
    issues.push({ at, message: `at most ${MAX_PARAMS} parameters` })
  }
  raw.forEach((p, i) => {
    const loc = `${at}.${i}`
    if (!isPlainObject(p)) {
      issues.push({ at: loc, message: 'parameter must be an object' })
      return
    }
    if (typeof p.name !== 'string' || !FIELD_RE.test(p.name)) {
      issues.push({ at: loc, message: 'parameter needs a name' })
      return
    }
    if (names.has(p.name)) {
      issues.push({ at: loc, message: `duplicate parameter '${p.name}'` })
    }
    names.set(p.name, p as unknown as WidgetApiParam)
    if (typeof p.type !== 'string' || !(API_PARAM_TYPES as readonly string[]).includes(p.type)) {
      issues.push({ at: loc, message: `unknown parameter type '${String(p.type)}'` })
    }
    if (p.enum !== undefined) {
      if (!Array.isArray(p.enum) || !p.enum.length) {
        issues.push({ at: loc, message: 'enum must be a non-empty list' })
      } else if (p.enum.length > MAX_ENUM_VALUES) {
        issues.push({ at: loc, message: `enum may hold at most ${MAX_ENUM_VALUES} values` })
      } else if (p.enum.some((v) => typeof v !== 'string' && typeof v !== 'number' && typeof v !== 'boolean')) {
        issues.push({ at: loc, message: 'enum values must be scalars' })
      }
    }
    if (p.required !== undefined && typeof p.required !== 'boolean') {
      issues.push({ at: loc, message: 'required must be a boolean' })
    }
    if (p.maxLength !== undefined
      && (typeof p.maxLength !== 'number' || p.maxLength < 1 || p.maxLength > MAX_LITERAL_CHARS)) {
      issues.push({ at: loc, message: `maxLength must be 1..${MAX_LITERAL_CHARS}` })
    }
    // A default that the enum forbids would make the endpoint 404 whenever the
    // param is omitted — a broken endpoint that looks configured.
    if (p.default !== undefined && Array.isArray(p.enum)
      && !p.enum.some((v) => String(v) === String(p.default))) {
      issues.push({ at: loc, message: 'default is not one of the enum values' })
    }
    if (p.required === true && p.default !== undefined) {
      issues.push({ at: loc, message: 'a required parameter cannot also have a default' })
    }
  })
  return names
}

function checkEndpoint(
  raw: unknown,
  at: string,
  issues: ApiSpecIssue[],
  seen: Set<string>
): void {
  if (!isPlainObject(raw)) {
    issues.push({ at, message: 'endpoint must be an object' })
    return
  }
  if (typeof raw.name !== 'string' || !NAME_RE.test(raw.name)) {
    issues.push({ at, message: 'endpoint needs a url-safe name (lowercase, digits, dashes)' })
  } else if (seen.has(raw.name)) {
    issues.push({ at, message: `duplicate endpoint '${raw.name}' in this controller` })
  } else {
    seen.add(raw.name)
  }

  if (raw.method !== 'GET' && raw.method !== 'POST') {
    issues.push({ at, message: "method must be 'GET' or 'POST'" })
  }
  const auth: WidgetApiAuth = isAuthTier(raw.auth) ? raw.auth : 'owner'
  if (!isAuthTier(raw.auth)) {
    issues.push({ at, message: `auth must be one of ${API_AUTH_TIERS.join(', ')}` })
  }

  if (raw.audience !== undefined) {
    if (!(API_AUDIENCES as readonly string[]).includes(raw.audience as string)) {
      issues.push({ at, message: `unknown audience '${String(raw.audience)}'` })
    } else if (auth !== 'user') {
      // An audience on a public endpoint reads as a restriction and is not one;
      // on an owner endpoint it is noise. Either way the author believes
      // something false about who can call it.
      issues.push({ at, message: "audience only applies when auth is 'user'" })
    }
    if (raw.audience === 'friend_tag'
      && (typeof raw.audienceTag !== 'string' || !TAG_RE.test(raw.audienceTag))) {
      issues.push({ at, message: "audience 'friend_tag' needs an audienceTag" })
    }
  }

  if (raw.ttlSeconds !== undefined) {
    if (typeof raw.ttlSeconds !== 'number' || !Number.isInteger(raw.ttlSeconds)
      || raw.ttlSeconds < MIN_TTL_SECONDS || raw.ttlSeconds > MAX_TTL_SECONDS) {
      issues.push({ at, message: `ttlSeconds must be ${MIN_TTL_SECONDS}..${MAX_TTL_SECONDS}` })
    }
    if (raw.method === 'POST' && raw.ttlSeconds) {
      issues.push({ at, message: 'a POST endpoint cannot be cached' })
    }
  }

  const paramNames = checkParams(raw.params, `${at}.params`, issues)

  if (!Array.isArray(raw.steps) || !raw.steps.length) {
    issues.push({ at, message: 'an endpoint needs at least one step' })
    return
  }
  if (raw.steps.length > MAX_STEPS) {
    issues.push({ at, message: `an endpoint may run at most ${MAX_STEPS} steps` })
  }

  const bound = new Set<string>()
  let writes = false
  raw.steps.forEach((step, i) => {
    const name = checkStep(step, `${at}.steps.${i}`, issues, bound, auth, paramNames)
    if (name) bound.add(name)
    if (isPlainObject(step) && (step.op === 'records.put' || step.op === 'records.delete')) writes = true
  })

  // A GET that writes is a GET that a crawler, a link preview or a browser
  // prefetch will fire. HTTP semantics are load-bearing here, not decorative.
  if (raw.method === 'GET' && writes) {
    issues.push({ at, message: 'a GET endpoint cannot write records — declare it as POST' })
  }

  // A per-caller answer cannot go in a cache keyed on parameters alone. See
  // isCallerDependent — this is the publish-time half of that refusal.
  if (typeof raw.ttlSeconds === 'number' && raw.ttlSeconds > 0
    && isCallerDependent(raw.steps as WidgetApiStep[])) {
    issues.push({
      at,
      message: 'this endpoint answers differently for each caller, so it cannot be cached — set ttlSeconds to 0'
    })
  }

  if (raw.respond !== undefined) {
    if (typeof raw.respond !== 'string' || !bound.has(raw.respond)) {
      issues.push({ at, message: `respond names '${String(raw.respond)}', which no step binds` })
    }
  }

  // Refs into `input` must name a declared parameter: a spec that reads
  // `input.symbol` while declaring only `ticker` is silently broken, and the
  // whole point of declaring parameters is that the console can list them.
  const walkInputRefs = (value: unknown, loc: string): void => {
    if (isRef(value)) {
      const path = parseRefPath(value.$ref)
      if (path?.[0] === 'input') {
        const name = path[1]
        if (!name || !paramNames.has(name)) {
          issues.push({ at: loc, message: `'${value.$ref}' names an undeclared parameter` })
        }
      }
      return
    }
    if (Array.isArray(value)) return value.forEach((v, i) => walkInputRefs(v, `${loc}.${i}`))
    if (isPlainObject(value)) {
      for (const [k, v] of Object.entries(value)) walkInputRefs(v, `${loc}.${k}`)
    }
  }
  raw.steps.forEach((step, i) => walkInputRefs(step, `${at}.steps.${i}`))
}

/**
 * Validate a whole spec.
 *
 * Total: it never throws, and it returns EVERY problem it found rather than the
 * first, because the caller is usually a person looking at a form or an AI about
 * to repair its own output — and both do better with the whole list.
 */
export function validateApiSpec(raw: unknown): ApiSpecValidation {
  const issues: ApiSpecIssue[] = []
  if (!isPlainObject(raw)) {
    return { ok: false, issues: [{ at: '', message: 'spec must be an object' }] }
  }
  if (raw.version !== 1) {
    issues.push({ at: 'version', message: 'unsupported spec version' })
  }
  if (raw.slug !== undefined && (typeof raw.slug !== 'string' || !NAME_RE.test(raw.slug))) {
    issues.push({ at: 'slug', message: 'slug must be lowercase letters, digits and dashes' })
  }
  if (raw.minimumAuth !== undefined && !isAuthTier(raw.minimumAuth)) {
    issues.push({ at: 'minimumAuth', message: `minimumAuth must be one of ${API_AUTH_TIERS.join(', ')}` })
  }

  const controllers = raw.controllers
  if (!Array.isArray(controllers)) {
    issues.push({ at: 'controllers', message: 'controllers must be a list' })
    return { ok: false, issues }
  }
  if (controllers.length > MAX_CONTROLLERS) {
    issues.push({ at: 'controllers', message: `at most ${MAX_CONTROLLERS} controllers` })
  }

  const controllerNames = new Set<string>()
  let total = 0
  controllers.forEach((c, i) => {
    const at = `controllers.${i}`
    if (!isPlainObject(c)) {
      issues.push({ at, message: 'controller must be an object' })
      return
    }
    if (typeof c.name !== 'string' || !NAME_RE.test(c.name)) {
      issues.push({ at, message: 'controller needs a url-safe name' })
    } else if (controllerNames.has(c.name)) {
      issues.push({ at, message: `duplicate controller '${c.name}'` })
    } else {
      controllerNames.add(c.name)
    }
    if (!Array.isArray(c.endpoints) || !c.endpoints.length) {
      issues.push({ at, message: 'a controller needs at least one endpoint' })
      return
    }
    if (c.endpoints.length > MAX_ENDPOINTS_PER_CONTROLLER) {
      issues.push({ at, message: `at most ${MAX_ENDPOINTS_PER_CONTROLLER} endpoints per controller` })
    }
    total += c.endpoints.length
    const seen = new Set<string>()
    c.endpoints.forEach((e, j) => checkEndpoint(e, `${at}.endpoints.${j}`, issues, seen))
  })

  if (total > MAX_ENDPOINTS) {
    issues.push({ at: 'controllers', message: `a widget may publish at most ${MAX_ENDPOINTS} endpoints` })
  }

  if (issues.length) return { ok: false, issues }
  return { ok: true, issues: [], spec: raw as unknown as WidgetApiSpec }
}

// ─────────────────────────────────────────────────────────────────────────────
// Derived views. Used by the console, the publish path and the docs generator,
// so "what endpoints does this widget have" has one answer.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Does this endpoint's answer depend on WHO is asking?
 *
 * True when any step reads `caller.*`, or queries records with `mine`. Such an
 * endpoint must never be served from the shared cache, because the cache is
 * keyed on the declared inputs and nothing else: Alice calls a `user`-tier GET
 * with `mine: true` and no params, her rows land under the empty param key, and
 * Bob — a different signed-in user who passes the same tier gate — is handed
 * them within the ttl. No crafted request, no mistake by the author.
 *
 * Enforced two ways, deliberately. validateApiSpec refuses to publish such an
 * endpoint with a ttl at all, so the author is told at publish time; and the
 * route checks this again before reaching for the cache, so a row written by an
 * older build — or by any future writer that skips validation — still cannot
 * leak.
 */
export function isCallerDependent(steps: readonly WidgetApiStep[]): boolean {
  const readsCaller = (value: unknown): boolean => {
    if (isRef(value)) return parseRefPath(value.$ref)?.[0] === 'caller'
    if (Array.isArray(value)) return value.some(readsCaller)
    if (value && typeof value === 'object') return Object.values(value).some(readsCaller)
    return false
  }
  return steps.some((step) => {
    if (step.op === 'records.query' && step.mine) return true
    return readsCaller(step)
  })
}

/** One endpoint flattened with its controller, in URL order. */
export interface FlatApiEndpoint {
  controller: string
  endpoint: WidgetApiEndpoint
  /** Tier after the widget-wide floor is applied. */
  auth: WidgetApiAuth
  /** Path relative to the widget: `<controller>/<endpoint>`. */
  path: string
}

export function flattenEndpoints(spec: WidgetApiSpec): FlatApiEndpoint[] {
  const floor = spec.minimumAuth ?? 'public'
  const out: FlatApiEndpoint[] = []
  for (const controller of spec.controllers ?? []) {
    for (const endpoint of controller.endpoints ?? []) {
      out.push({
        controller: controller.name,
        endpoint,
        auth: effectiveAuth(endpoint.auth, floor),
        path: `${controller.name}/${endpoint.name}`
      })
    }
  }
  return out
}

/** The public URL an endpoint answers on. One definition, so the console, the
 *  curl snippet, the docs and ctx.api cannot spell it differently. */
export function endpointUrl(
  username: string,
  apiSlug: string,
  controller: string,
  endpoint: string,
  origin = ''
): string {
  return `${origin}/${username}/api/widgets/${apiSlug}/${controller}/${endpoint}`
}

/** Does this spec reach the author's credentials anywhere? The publish dialog
 *  says so out loud, because it is the consequential half of publishing. */
export function usesOwnerCredentials(spec: WidgetApiSpec): boolean {
  return flattenEndpoints(spec).some((f) => f.endpoint.steps.some((s) => s.op === 'venue'))
}

/** Every venue a spec touches, for the publish dialog's "this will call…" list. */
export function specVenues(spec: WidgetApiSpec): string[] {
  const venues = new Set<string>()
  for (const f of flattenEndpoints(spec)) {
    for (const step of f.endpoint.steps) {
      if (step.op === 'venue') venues.add(step.venue)
    }
  }
  return [...venues].sort()
}

/** Collections a spec reads or writes — what the storage quota is charged
 *  against, what the author is shown before enabling writes, and what the Data tab
 *  lists for a widget without a backend. Takes the record's stored spec as it is
 *  (absent, or never validated): a step without a usable collection name is skipped. */
export function specCollections(spec: WidgetApiSpec | null | undefined): string[] {
  const names = new Set<string>()
  if (!spec) return []
  for (const f of flattenEndpoints(spec)) {
    for (const step of f.endpoint?.steps ?? []) {
      if (step?.op === 'records.query' || step?.op === 'records.put' || step?.op === 'records.delete') {
        if (typeof step.collection === 'string' && RECORD_COLLECTION_RE.test(step.collection)) names.add(step.collection)
      }
    }
  }
  return [...names].sort()
}

/** An empty spec, for a widget that has not declared an API yet. */
export function emptyApiSpec(): WidgetApiSpec {
  return { version: 1, controllers: [] }
}
