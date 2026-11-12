// The research tools of a widget build: venue reference docs, the endpoint probe, the
// public-API directory search and Anthropic's web search. Re-exported by
// ~/codegen/widgetToolLoop.

import type { ServerToolSpec, ToolDef } from '../types'

/** The single retrieval tool: pull one venue reference doc on demand. The paths it
 *  accepts are the ones injected into the prompt under "Available reference docs". */
export const WIDGET_DOC_TOOLS: ToolDef[] = [
  {
    name: 'get_venue_doc',
    description:
      "Read the full text of one venue API reference doc listed under \"Available reference docs\" " +
      'in the request. Call it BEFORE writing code that depends on exact endpoint paths, ' +
      'parameter names, symbol formats or response fields. Pass the path exactly as listed, ' +
      "e.g. 'oanda/v20/endpoints/Order.md'.",
    input_schema: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Doc path exactly as listed in Available reference docs.' }
      },
      required: ['path']
    }
  }
]

/** The endpoint-verification tool: GET a public keyless https endpoint through the
 *  SAME server proxy ctx.data.http() uses at runtime, mid-generation, so the model
 *  can confirm an endpoint exists and read its real response shape before writing
 *  code that depends on it. Result formatting lives in codegen/probe.ts (shared by
 *  all three executors). */
export const PROBE_URL_TOOL: ToolDef = {
  name: 'probe_url',
  description:
    'Fetch a public keyless https endpoint RIGHT NOW, through the same server proxy ' +
    'ctx.data.http() uses at runtime, and see the real HTTP status plus response body (truncated). ' +
    'GET by default; pass method:"POST" with `body` (and `contentType`) for the query APIs whose ' +
    'query cannot fit in a URL — SPARQL (application/sparql-query), Overpass QL (text/plain), ' +
    'GraphQL (application/json). PROBE THOSE TOO: a query that names a wrong property or tag is ' +
    'syntactically perfect and silently returns zero rows, and a GET of those endpoints proves ' +
    'nothing (Overpass answers 400 without a query, SPARQL endpoints simply hang). Check the row ' +
    'count you actually got back before shipping the query. ' +
    'Use it while building to verify any endpoint you have not already confirmed in this ' +
    'conversation and to read the REAL response shape before writing parsing code — never ship ' +
    'a URL written from memory unprobed. Same rules as ctx.data.http(): https only, credentials ' +
    'are never attached (do not probe authenticated venue APIs), a non-2xx status is returned, ' +
    'not thrown. The result is for YOU during this build; the widget itself must still call ' +
    'ctx.data.http({ url }) at runtime.',
  input_schema: {
    type: 'object',
    properties: {
      url: { type: 'string', description: 'The absolute https URL to fetch.' },
      as: {
        type: 'string',
        enum: ['json', 'text'],
        description: "How to read the body (default 'json'; JSON parse failures fall back to raw text)."
      },
      method: {
        type: 'string',
        enum: ['GET', 'POST'],
        description: "Default 'GET'. Use 'POST' only for query APIs that require it (SPARQL, Overpass QL, GraphQL)."
      },
      body: {
        type: 'string',
        description: 'The request body for a POST — the query itself, sent verbatim.'
      },
      contentType: {
        type: 'string',
        description:
          "The POST body's content type: 'application/sparql-query', 'text/plain' for Overpass QL, "
          + "'application/json' for GraphQL (the default)."
      },
      headers: {
        type: 'object',
        additionalProperties: { type: 'string' },
        description:
          'Optional request headers, the same safe subset ctx.data.http() forwards: accept, '
          + 'accept-language and x-tenant (multi-tenant public APIs such as LiveTrail, which '
          + "answers 'X-Tenant not provided' without it). Anything else is dropped."
      }
    },
    required: ['url']
  }
}

/** The directory-search tool: find a keyless public API by topic across all ~700
 *  entries at once. The prompt can only afford to carry the 47 category NAMES, so
 *  without this the model has to guess which category owns its subject before it can
 *  read one — and most real requests ("tide times", "air quality") sit under a
 *  category nobody would guess. Result formatting lives in codegen/publicApiSearch.ts
 *  (shared by all three executors). */
export const SEARCH_PUBLIC_APIS_TOOL: ToolDef = {
  name: 'search_public_apis',
  description:
    'Search the Public APIs directory — ~700 authentication-free https APIs across ~47 categories — ' +
    'by topic, matching each entry\'s name AND description. Use it whenever no venue capability card ' +
    'covers the request and you need a keyless source, INSTEAD of guessing which category doc to read ' +
    'or inventing an endpoint from memory. Returns name, category, description and a DOCUMENTATION ' +
    'link (not an endpoint): derive the endpoint from those docs, then confirm it with probe_url ' +
    'before writing code. Every result is keyless, so the widget calls it with ctx.data.http({ url }).',
  input_schema: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          "One or two topic words, e.g. 'earthquake', 'holidays', 'air quality'. Matched as a " +
          'substring against name and description, so prefer a broad word over a long phrase.'
      }
    },
    required: ['query']
  }
}

/** One-shot generation toolset: reference docs (when any are indexed) + the probe +
 *  the directory search. Shared by the Nitro route and the BYOK client so the two
 *  modes can't drift. */
export function widgetGenerationTools(hasDocs: boolean): ToolDef[] {
  return hasDocs
    ? [...WIDGET_DOC_TOOLS, PROBE_URL_TOOL, SEARCH_PUBLIC_APIS_TOOL]
    : [PROBE_URL_TOOL, SEARCH_PUBLIC_APIS_TOOL]
}

/** Anthropic's native web search — lets the creator look up current API details,
 *  symbol formats or examples while building. Runs server-side and bills to whoever
 *  holds the key (the user's own in BYOK, the deployment's in platform mode). Gated
 *  behind the composer's web-search toggle.
 *
 *  `allowed_callers: ['direct']` is REQUIRED: from `_20260209` the default caller is
 *  Anthropic's code-execution container (dynamic filtering), which the models without
 *  programmatic tool calling (Haiku 4.5) reject with a hard 400 for the whole request.
 *  Direct invocation also keeps the request ZDR-eligible. */
export const WEB_SEARCH_TOOL: ServerToolSpec = { type: 'web_search_20260209', name: 'web_search', max_uses: 5, allowed_callers: ['direct'] }
