// The Public API section's state (Backend tab): the widget's declared spec, what is live, and how to
// exercise it.
//
// Three jobs, deliberately in one composable because they are three views of one
// question the author is asking — "what does my widget expose?":
//
//   DRAFT      the spec stored on the widget record (WidgetRecord.api), edited
//              here or written by the AI builder. Changing it publishes nothing.
//   PUBLISHED  what widget_api_info reports is actually serving, which is the
//              only thing a stranger's URL can reach. The gap between the two is
//              the "unpublished changes" the tab shows.
//   TRY IT     a real request to the real URL, so what the console proves is the
//              deployed endpoint rather than a local simulation of it.
//
// Publishing is the consequential act — it can put the author's broker
// credential behind a URL anyone calls — so it goes through planApiPublish
// first, which resolves connections, refuses a spec it cannot fully back, and
// hands back the sentences the dialog states out loud.

import { getWidgetRecord, setWidgetApiSpec } from '~/widgets/db'
import {
  emptyApiSpec,
  flattenEndpoints,
  endpointUrl,
  validateApiSpec,
  type ApiSpecIssue,
  type WidgetApiSpec,
  type FlatApiEndpoint
} from '~/widgets/apiSpec'
import { holdCredentialedEndpoints, planApiPublish, publishConsequences, type PublishConnection } from '~/widgets/apiPublish'

/** One endpoint as widget_api_info reports it — the redacted view. `steps` is
 *  never in it: it names the owner's connection ids and stays server-side. */
export interface LiveEndpoint {
  controller: string
  name: string
  method: string
  auth: string
  audience: string
  summary: string | null
  params: unknown[]
  ttlSeconds: number
  usesVenues: string[]
  writes: boolean
}

export interface LiveApi {
  enabled: boolean
  slug?: string
  title?: string | null
  description?: string | null
  minimumAuth?: string
  isOwner?: boolean
  ownerUsername?: string | null
  endpoints: LiveEndpoint[]
}

const OFFLINE: LiveApi = { enabled: false, endpoints: [] }

export function useWidgetApi(widgetId: () => string) {
  const client = useSupabaseClient()
  // 0148 is applied by hand by the operator, so database.types.ts does not know
  // these three functions until it is regenerated — and a tab that stops
  // compiling between those two moments would be a reason to skip the migration.
  // The same escape hatch server/utils/sharedRateLimit.ts documents; the shapes
  // are pinned by the tests rather than by the generated union.
  const supabase = client as unknown as {
    rpc: (fn: string, args: Record<string, unknown>) => PromiseLike<{
      data: unknown
      error: { message: string } | null
    }>
  }

  const spec = ref<WidgetApiSpec>(emptyApiSpec())
  const live = ref<LiveApi>(OFFLINE)
  const lineageId = ref<string | null>(null)
  const loading = ref(false)
  const publishing = ref(false)
  const error = ref<string | null>(null)

  /** Validation of the DRAFT, recomputed as it is edited. The tab shows these
   *  inline rather than only on publish: an author who learns at publish time
   *  that a param needs an enum has already written the rest of the endpoint. */
  const issues = computed<ApiSpecIssue[]>(() => validateApiSpec(spec.value).issues)
  const valid = computed(() => issues.value.length === 0)

  const endpoints = computed<FlatApiEndpoint[]>(() =>
    valid.value ? flattenEndpoints(spec.value) : []
  )

  /** The draft says something the published version does not. Compared as
   *  canonical JSON rather than by a dirty flag, so an edit-and-undo settles
   *  back to "published" instead of nagging forever. */
  const unpublished = computed(() => {
    if (!live.value.enabled) return endpoints.value.length > 0
    const here = endpoints.value.map((f) => `${f.path}:${f.endpoint.method}:${f.auth}`).sort()
    const there = live.value.endpoints
      .map((e) => `${e.controller}/${e.name}:${e.method}:${e.auth}`)
      .sort()
    return here.join('|') !== there.join('|')
  })

  async function load(): Promise<void> {
    loading.value = true
    error.value = null
    try {
      const record = await getWidgetRecord(widgetId())
      spec.value = record?.api ?? emptyApiSpec()
      lineageId.value = record?.lineage?.id ?? null
      live.value = OFFLINE
      if (!lineageId.value) return
      const { data } = await supabase.rpc('widget_api_info', { p_lineage: lineageId.value })
      // A widget with no published API is the common case, not an error — the
      // RPC answers `enabled: false` rather than failing, so nothing here throws.
      if (data && typeof data === 'object') live.value = data as unknown as LiveApi
    } catch (e) {
      error.value = (e as Error)?.message ?? 'Could not load this API'
    } finally {
      loading.value = false
    }
  }

  /** Persist the draft. Publishing is separate and explicit. */
  async function saveDraft(next: WidgetApiSpec): Promise<void> {
    spec.value = next
    await setWidgetApiSpec(widgetId(), next)
  }

  /** What publishing this draft would commit the author to, without doing it. */
  function preview(connections: readonly PublishConnection[]) {
    const plan = planApiPublish(spec.value, connections)
    return { plan, consequences: publishConsequences(plan) }
  }

  async function publish(connections: readonly PublishConnection[], opts: { slug?: string; hold?: boolean } = {}) {
    const plan = planApiPublish(spec.value, connections)
    if (!plan.ok) return { ok: false as const, issues: plan.issues }
    // An automatic publish holds what needs the owner's yes (see holdCredentialedEndpoints).
    const { rows, held } = opts.hold
      ? holdCredentialedEndpoints(plan.rows, live.value.endpoints ?? [])
      : { rows: plan.rows, held: [] as string[] }
    if (!lineageId.value) {
      // A widget with no lineage has never been committed, so there is nothing
      // stable for a URL to address (app/widgets/lineage.ts).
      return { ok: false as const, issues: [{ at: '', message: 'Build this widget before publishing its API' }] }
    }

    publishing.value = true
    error.value = null
    try {
      const { data, error: rpcError } = await supabase.rpc('publish_widget_api', {
        p_lineage: lineageId.value,
        p_asset_id: null,
        p_slug: opts.slug ?? spec.value.slug ?? null,
        p_title: spec.value.title ?? null,
        p_description: spec.value.description ?? null,
        p_minimum_auth: spec.value.minimumAuth ?? 'public',
        p_spec: spec.value as never,
        p_endpoints: rows as never
      })
      if (rpcError) throw new Error(rpcError.message)
      await load()
      return { ok: true as const, result: data, held }
    } catch (e) {
      const message = (e as Error)?.message ?? 'Could not publish this API'
      error.value = message
      return { ok: false as const, issues: [{ at: '', message }] }
    } finally {
      publishing.value = false
    }
  }

  /** Take the whole API offline without republishing the widget. */
  async function disable(): Promise<void> {
    if (!lineageId.value) return
    await supabase.rpc('disable_widget_api', { p_lineage: lineageId.value })
    await load()
  }

  /** The public URL of one endpoint, or null while the API is unpublished —
   *  there is no URL to show for something that is not serving. */
  function urlFor(controller: string, name: string, absolute = false): string | null {
    const username = live.value.ownerUsername
    const slug = live.value.slug
    if (!username || !slug) return null
    return endpointUrl(
      username, slug, controller, name,
      absolute && typeof window !== 'undefined' ? window.location.origin : ''
    )
  }

  /**
   * Call an endpoint for real.
   *
   * Same-origin and with the viewer's session, which is exactly what the author
   * wants to test: whether the tier gate lets THEM through is a different
   * question from whether it lets a stranger through, and the console labels
   * which one it just asked.
   */
  async function tryIt(
    controller: string,
    name: string,
    method: string,
    input: Record<string, string>
  ): Promise<{ status: number; body: unknown; ms: number }> {
    const base = urlFor(controller, name)
    if (!base) throw new Error('Publish this API before calling it')
    const started = Date.now()
    const isGet = method.toUpperCase() === 'GET'
    const query = new URLSearchParams(
      Object.entries(input).filter(([, v]) => v !== '')
    ).toString()

    const res = await fetch(isGet && query ? `${base}?${query}` : base, {
      method: isGet ? 'GET' : 'POST',
      ...(isGet
        ? {}
        : {
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(input)
          })
    })
    const text = await res.text()
    let body: unknown = text
    try {
      body = JSON.parse(text)
    } catch {
      // Not JSON — an error page or a plain message. Shown as text rather than
      // swallowed, because "what did it actually answer" is the whole point.
    }
    return { status: res.status, body, ms: Date.now() - started }
  }

  return {
    spec, live, issues, valid, endpoints, unpublished, lineageId,
    loading, publishing, error,
    load, saveDraft, preview, publish, disable, urlFor, tryIt
  }
}
