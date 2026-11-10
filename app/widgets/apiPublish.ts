// Turning a declared API spec into the rows that actually serve it.
//
// The spec (app/widgets/apiSpec.ts) is what an author or the AI builder writes:
// it names VENUES, because that is what a person thinks in. The endpoint rows
// name CONNECTIONS, because that is what the executor spends. This module is the
// one place that translation happens, and it happens at PUBLISH — never at
// request time.
//
// That timing is the point. If the executor resolved "which of my OANDA keys" on
// each request, then which credential a public URL spends would depend on the
// author's account state at that moment: adding a connection could silently
// re-point a live endpoint, and removing one could silently re-point it
// somewhere else. Freezing it into the row makes the endpoint a contract — the
// same reason widget_data_endpoints stores connection_id (0132).
//
// Pure: no Vue, no I/O. The caller supplies the connection map; the publish
// composable reads it from the connections store and the RPC writes what comes
// back.

import {
  flattenEndpoints,
  validateApiSpec,
  type ApiSpecIssue,
  type WidgetApiSpec,
  type WidgetApiStep
} from '~/widgets/apiSpec'

/** One of the author's connections, as the publish path needs to see it. */
export interface PublishConnection {
  id: string
  venueId: string
  /** Preferred when an author has several at one venue and named none. */
  isDefault?: boolean
  label?: string
}

/** An endpoint row, in the shape publish_widget_api (0148) expects. */
export interface WidgetApiEndpointRow {
  controller: string
  name: string
  method: 'GET' | 'POST'
  auth: string
  audience: string
  audienceTag: string | null
  summary: string | null
  params: unknown[]
  steps: WidgetApiStep[]
  respond: string | null
  ttlSeconds: number
}

export interface ApiPublishPlan {
  ok: boolean
  /** Everything wrong with the spec or the plan, in one list. */
  issues: ApiSpecIssue[]
  rows: WidgetApiEndpointRow[]
  /** Venues the published endpoints will call with the author's credentials —
   *  what the publish dialog names out loud before the author agrees. */
  venues: string[]
  /** Connections that will be spent, so the dialog can name them too. */
  connections: PublishConnection[]
  /** True when any endpoint stores or removes records. */
  writes: boolean
  /** Endpoints reachable with no account at all. */
  publicEndpoints: number
}

/**
 * Choose which connection backs a venue step.
 *
 * An explicit `connection` on the step wins, but only if it is really the
 * author's and really at that venue — a spec is authored by an LLM and edited by
 * hand, and a connection id that names someone else's connection or a different
 * venue is a spec bug that must not become a published endpoint.
 *
 * Otherwise: the author's default at that venue, or their only one. Several
 * connections at one venue and no default is genuinely ambiguous, and guessing
 * would silently pick which broker account a public URL reads from.
 */
export function resolveStepConnection(
  venueId: string,
  requested: string | undefined,
  connections: readonly PublishConnection[]
): { id: string } | { error: string } {
  const atVenue = connections.filter((c) => c.venueId === venueId)
  if (!atVenue.length) {
    return { error: `connect ${venueId} before publishing an endpoint that reads from it` }
  }
  if (requested) {
    const match = atVenue.find((c) => c.id === requested)
    if (!match) {
      return { error: `that ${venueId} connection is not one of yours` }
    }
    return { id: match.id }
  }
  if (atVenue.length === 1) return { id: atVenue[0]!.id }
  const preferred = atVenue.find((c) => c.isDefault)
  if (preferred) return { id: preferred.id }
  return {
    error: `you have ${atVenue.length} ${venueId} connections — say which one this endpoint should use`
  }
}

/**
 * Build the publish plan for a spec.
 *
 * Never throws and never partially publishes: either every endpoint can be
 * backed and the whole set is returned, or the issues are. A publish that
 * dropped the one endpoint it could not resolve would leave the author with a
 * live API missing a piece they believe is there.
 */
export function planApiPublish(
  rawSpec: unknown,
  connections: readonly PublishConnection[]
): ApiPublishPlan {
  const empty: ApiPublishPlan = {
    ok: false, issues: [], rows: [], venues: [], connections: [], writes: false, publicEndpoints: 0
  }

  const validated = validateApiSpec(rawSpec)
  if (!validated.ok || !validated.spec) {
    return { ...empty, issues: validated.issues }
  }
  const spec: WidgetApiSpec = validated.spec

  const issues: ApiSpecIssue[] = []
  const rows: WidgetApiEndpointRow[] = []
  const venues = new Set<string>()
  const used = new Map<string, PublishConnection>()
  let writes = false
  let publicEndpoints = 0

  for (const flat of flattenEndpoints(spec)) {
    const at = `${flat.controller}/${flat.endpoint.name}`
    const steps: WidgetApiStep[] = []

    for (const step of flat.endpoint.steps) {
      if (step.op !== 'venue') {
        steps.push(step)
        if (step.op === 'records.put' || step.op === 'records.delete') writes = true
        continue
      }
      venues.add(step.venue)
      const resolved = resolveStepConnection(step.venue, step.connection, connections)
      if ('error' in resolved) {
        issues.push({ at, message: resolved.error })
        continue
      }
      const connection = connections.find((c) => c.id === resolved.id)
      if (connection) used.set(connection.id, connection)
      // Stamped, not referenced: the row carries the id it will spend, so a
      // later change to the author's connections cannot re-point a live URL.
      steps.push({ ...step, connection: resolved.id })
    }

    if (flat.auth === 'public') publicEndpoints += 1

    rows.push({
      controller: flat.controller,
      name: flat.endpoint.name,
      method: flat.endpoint.method,
      // The EFFECTIVE tier, with the widget-wide floor already applied — the row
      // is what the server gates on, so the floor must be baked in rather than
      // re-derived from two columns at request time.
      auth: flat.auth,
      audience: flat.auth === 'user' ? (flat.endpoint.audience ?? 'everyone') : 'everyone',
      audienceTag: flat.endpoint.audience === 'friend_tag'
        ? (flat.endpoint.audienceTag ?? null)
        : null,
      summary: flat.endpoint.summary ?? null,
      params: flat.endpoint.params ?? [],
      steps,
      respond: flat.endpoint.respond ?? null,
      ttlSeconds: flat.endpoint.method === 'GET' ? (flat.endpoint.ttlSeconds ?? 0) : 0
    })
  }

  if (issues.length) {
    return { ...empty, issues, venues: [...venues].sort() }
  }

  return {
    ok: true,
    issues: [],
    rows,
    venues: [...venues].sort(),
    connections: [...used.values()],
    writes,
    publicEndpoints
  }
}

/** An endpoint as it is published now, for what a republish must not close again. */
export interface PublishedEndpoint {
  controller: string
  name: string
  auth: string
}

/**
 * What an AUTOMATIC publish may open by itself.
 *
 * A build can publish its API with nobody at the keyboard, but an endpoint that reads through
 * the owner's connection puts their account behind a URL, and that needs a person's yes. So
 * such an endpoint goes out owner-only and is reported as held, until the owner approves it
 * (a normal publish, which states the consequences). An endpoint already serving at the tier
 * it asks for has had that yes: later builds do not close it again. A new tier asks again.
 *
 * Pure: returns copies.
 */
export function holdCredentialedEndpoints(
  rows: readonly WidgetApiEndpointRow[],
  published: readonly PublishedEndpoint[]
): { rows: WidgetApiEndpointRow[]; held: string[] } {
  const open = new Set(published.map((p) => `${p.controller}/${p.name}/${p.auth}`))
  const held: string[] = []
  const out = rows.map((row) => {
    const credentialed = row.steps.some((step) => step.op === 'venue')
    if (!credentialed || row.auth === 'owner' || open.has(`${row.controller}/${row.name}/${row.auth}`)) return row
    held.push(`${row.controller}/${row.name}`)
    return { ...row, auth: 'owner' }
  })
  return { rows: out, held }
}

/**
 * Strip everything private from a spec before it travels.
 *
 * Only one thing qualifies today, and it is the important one: `connection` on a
 * venue step names a row in the AUTHOR'S vault. It is meaningless to anyone else
 * holding the widget, and publishing an internal id for no benefit is exactly
 * what dataSignature.ts refuses to do when it keeps connectionId out of a feed
 * URL.
 *
 * Applied on the way OUT (share/publish an artifact). Nothing on the way in
 * needs to trust it: an installed copy's endpoint rows are written from the new
 * holder's own publish plan, so a forged `connection` in an incoming payload is
 * discarded by planApiPublish rather than believed.
 */
export function stripApiConnections(spec: WidgetApiSpec): WidgetApiSpec {
  return {
    ...spec,
    controllers: (spec.controllers ?? []).map((controller) => ({
      ...controller,
      endpoints: (controller.endpoints ?? []).map((endpoint) => ({
        ...endpoint,
        steps: (endpoint.steps ?? []).map((step) => {
          if (step.op !== 'venue' || step.connection === undefined) return step
          const { connection: _dropped, ...rest } = step
          return rest as WidgetApiStep
        })
      }))
    }))
  }
}

/**
 * What the author is agreeing to, in one sentence each.
 *
 * Publishing an API is the most consequential button in the widget workbench —
 * it can put the author's broker credential behind a URL a stranger calls — so
 * the dialog states the consequences rather than listing settings. Kept here,
 * beside the plan, so the warnings cannot fall out of step with what is actually
 * published.
 */
export function publishConsequences(plan: ApiPublishPlan): string[] {
  const out: string[] = []
  if (plan.venues.length) {
    out.push(
      `Requests will read ${plan.venues.join(', ')} using your connection — callers never see your keys, only the data these endpoints return.`
    )
  }
  if (plan.publicEndpoints > 0) {
    out.push(
      `${plan.publicEndpoints} endpoint${plan.publicEndpoints === 1 ? '' : 's'} can be called by anyone, with no account.`
    )
  }
  if (plan.writes) {
    out.push('Some endpoints store data that callers send. You can clear it from this tab at any time.')
  }
  return out
}
