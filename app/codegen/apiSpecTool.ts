// The builder's tool for declaring a widget's HTTP API.
//
// A widget's API is a DECLARATIVE spec (app/widgets/apiSpec.ts), not code, so the
// model cannot write it into the file tree the way it writes a module — it has to
// hand back a structured document we validate. That is what this tool is.
//
// WHY IT IS DISPATCHED IN THE LOOP RATHER THAN IN EACH EXECUTOR
//
// There are four places that execute widget-builder tools: the platform route
// (server/api/widgets/generate.post.ts), the detached rescue
// (server/utils/widgetBuildJobs.ts runBuildJob), the BYOK browser path
// (useWidgetAI) and the starter build script. Every one of them ends its
// dispatcher with `Unknown tool: <name>`.
//
// A tool armed in three of the four fails in the worst possible way: the user's
// connection drops mid-build, the sweep rescues the job, the model asks for
// `write_api_spec`, gets "Unknown tool", reroutes into prose — and the user is
// handed a successful-looking build with code and an empty Public API, with no
// error anywhere. So this tool is handled inside runWidgetToolLoop's own
// dispatch, which all four share, and none of them needs to know it exists.
//
// It is also OFFERED only when the caller can persist what comes back (see
// `onApiSpec` in widgetToolLoop): a build that cannot save a spec must not
// advertise the ability to write one, or the model spends a round producing
// something that is then silently dropped.

import { validateApiSpec, MAX_ENDPOINTS, type WidgetApiSpec } from '~/widgets/apiSpec'

export const WRITE_API_SPEC_TOOL = {
  name: 'write_api_spec',
  description:
    'Declare (or replace) this widget\'s HTTP API: named controllers, each with endpoints '
    + 'that other people and other widgets can call. Use it when the user asks to expose, '
    + 'publish, share or receive data over an API, or to let a widget accept submissions. '
    + 'Endpoints are DECLARATIVE step pipelines, never code. Replaces the whole spec, so '
    + 'always send every controller you want to keep. Declaring an API does not publish it '
    + '— the user does that from the Public API section of the Backend tab.',
  input_schema: {
    type: 'object' as const,
    properties: {
      spec: {
        type: 'object',
        description:
          'The full spec: { version: 1, title?, description?, minimumAuth?, controllers: '
          + '[{ name, endpoints: [{ name, method, auth, summary?, params?, steps[], respond?, '
          + 'ttlSeconds? }] }] }. See the WIDGET APIs section of the contract for the step '
          + 'and value grammar.'
      }
    },
    required: ['spec']
  }
}

export interface ApiSpecToolOutcome {
  /** What to hand back to the model as the tool_result. */
  message: string
  /** Present only when the spec validated — the caller persists this. */
  spec?: WidgetApiSpec
}

/**
 * Validate what the model wrote and shape the answer it gets back.
 *
 * Pure: no I/O, no persistence. On failure it returns EVERY problem rather than
 * the first, because the model is about to repair its own output in the same
 * turn and a single issue at a time costs a round each.
 *
 * A refusal is not an error the loop should throw on — the model gets a
 * tool_result describing what is wrong and tries again, which is the whole point
 * of doing this in the loop rather than at publish time.
 */
export function applyApiSpecTool(input: Record<string, unknown>): ApiSpecToolOutcome {
  // Total over anything: the argument is model output routed through a tool
  // dispatcher, and a throw here would surface as a loop error rather than as a
  // tool_result the model can act on.
  const raw = input && typeof input === 'object' ? (input as { spec?: unknown }).spec : undefined
  if (raw === undefined || raw === null) {
    return { message: 'write_api_spec needs a `spec` object.' }
  }

  const result = validateApiSpec(raw)
  if (!result.ok || !result.spec) {
    const lines = result.issues
      .slice(0, 20)
      .map((i) => (i.at ? `- ${i.at}: ${i.message}` : `- ${i.message}`))
      .join('\n')
    return {
      message:
        `That API spec was not accepted. Fix these and call write_api_spec again:\n${lines}\n\n`
        + 'Reminders: a parameter that reaches a venue step must list its accepted values '
        + '(`enum`); `sql`, `filter`, `vector`, `ids` and `params` must be fixed values, not '
        + 'taken from the request; an http `url` is a literal (put the varying part in '
        + '`query`); a GET cannot write records; and an endpoint that reads `caller.*` or '
        + 'uses `mine` cannot be cached.'
    }
  }

  const spec = result.spec
  const count = spec.controllers.reduce((n, c) => n + (c.endpoints?.length ?? 0), 0)
  const names = spec.controllers
    .flatMap((c) => (c.endpoints ?? []).map((e) => `${e.method} ${c.name}/${e.name} (${e.auth})`))
    .join(', ')

  return {
    spec,
    message:
      `API spec accepted: ${count} endpoint${count === 1 ? '' : 's'} of ${MAX_ENDPOINTS} — ${names}. `
      + 'It is saved as a draft; tell the user it appears under Public API in the Backend tab and that publishing '
      + 'it there is what makes the URLs live.'
  }
}
