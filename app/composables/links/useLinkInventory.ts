// Everything this widget could be wired to, in one place: the other widgets
// (via useLinkableWidgets), the user's data Connections and their Backends
// (widgets whose tree carries app.json — a converted bot or agent is one of these,
// under the SAME id, so it replaces its old card rather than sitting beside it).
// The `bot` / `agent` attachment kinds survive only for attachments made before the
// conversion: they keep their label snapshot and their topic, but no new card of
// either kind is offered. Until this, the Links tab computed the source cards inline in
// LinksSourcePicker, so nothing else could see them — and the natural-language
// composer needs exactly that list to resolve "the price bot" to an id.
//
// Two mechanisms still sit behind these cards (a widget pick creates a Link with
// glue code; a source pick stages a WidgetAttachment for a rebuild — see
// attachmentDb.ts), but discovering them is one surface now, not two tabs.

import { computed, ref } from 'vue'
import { PROVIDERS } from '~/connections'
import { getCatalog } from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useLinkableWidgets, type LinkableWidgetEntry } from '~/composables/links/useLinkableWidgets'
import { useWidgetAppState } from '~/composables/widgets/useWidgetAppState'
import { getWidgetRecord } from '~/widgets/db'
import type { AttachmentKind } from '~/widgets/db/attachmentDb'
import { BACKEND_ICON } from '~/widgets/apps/icons'

/** Whether a source is usable right now. Connections are the only kind that can
 *  be listed but not yet reachable; backends you own are always 'ready'. */
export type LinkSourceStatus = 'connected' | 'keyless' | 'needsKey' | 'ready'

export interface LinkSourceCard {
  kind: AttachmentKind
  id: string
  label: string
  status: LinkSourceStatus
  icon: string
  logoUrl?: string
  logoFit?: 'cover' | 'contain'
  /** An agent's own accent hex. */
  accent?: string
  /** A backend's bus topic (`bot:<id>` / `agent:<id>` for a converted automation,
   *  `app:<widgetId>` otherwise) — what a subscribing widget passes to ctx.on(). */
  topic?: string
}

/** One candidate as the planner model sees it — ids plus just enough prose to
 *  tell two widgets apart. Deliberately code-free: the heavy per-endpoint code
 *  only goes to /api/links/generate, once a target has been chosen. */
export interface LinkPlanCandidate {
  id: string
  title: string
  /** 'screen' | 'workspace' | 'other' for widgets; the source status otherwise. */
  scope?: string
  summary?: string
}

const KIND_ICON: Record<AttachmentKind, string> = {
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit',
  backend: BACKEND_ICON
}

/** The topic a backend widget broadcasts on. A converted automation keeps the topic
 *  its subscribers already use (widgetId == the legacy id); anything else is reached
 *  under the app namespace. */
export function backendTopic(widgetId: string, legacyKind?: 'bot' | 'agent'): string {
  return legacyKind ? `${legacyKind}:${widgetId}` : `app:${widgetId}`
}

/** Connected first, then keyless, then the venues that still need a key — the
 *  connections you HAVE are the ones you came here to wire up. */
const STATUS_RANK: Record<LinkSourceStatus, number> = { connected: 0, keyless: 1, ready: 1, needsKey: 2 }

const SUMMARY_CAP = 240

/** A one-line "what is this widget" for the planner: its AI discovery metadata if
 *  it has any, otherwise the prompt that last built it. */
function summarize(rec: Awaited<ReturnType<typeof getWidgetRecord>>): string | undefined {
  if (!rec) return undefined
  const description = rec.meta?.description?.trim()
  if (description) return description.slice(0, SUMMARY_CAP)
  const active = rec.versions.find((v) => v.id === rec.activeVersionId) ?? rec.versions.at(-1)
  const prompt = active?.prompt?.trim()
  return prompt ? prompt.slice(0, SUMMARY_CAP) : undefined
}

export function useLinkInventory(widgetId: () => string) {
  const { entries: widgets, titleFor } = useLinkableWidgets(widgetId)
  const { connectionsForVenue, ensureLoaded: ensureConnections } = useConnections()
  // Which widgets are apps is known wherever a tree is read (useWidgetAppState); a
  // widget whose tree nobody opened this session is recognised from its record (a
  // deployment state on the head, or a legacy origin), read once per widget by load().
  const appState = useWidgetAppState()
  const recordFacts = ref<Record<string, { app: boolean, legacyKind?: 'bot' | 'agent' }>>({})

  /** Populate what this reads. Safe to call from every consumer — the Links tab opens
   *  this composable more than once (hub + composer): connections are single-flight
   *  already, and record facts are read only for widgets not seen yet. */
  async function load(): Promise<void> {
    await Promise.all([ensureConnections(), loadRecordFacts()])
  }

  async function loadRecordFacts(): Promise<void> {
    const ids = widgets.value.map((w) => w.id).filter((id) => !(id in recordFacts.value))
    if (!ids.length) return
    const records = await Promise.all(ids.map((id) => getWidgetRecord(id).catch(() => undefined)))
    const next = { ...recordFacts.value }
    ids.forEach((id, i) => {
      const r = records[i]
      const legacyKind = r?.origin?.legacyKind
      next[id] = { app: !!r?.app || !!legacyKind, ...(legacyKind ? { legacyKind } : {}) }
    })
    recordFacts.value = next
  }

  const connections = computed<LinkSourceCard[]>(() =>
    getCatalog()
      .filter((v) => v.available && v.kind !== 'ai' && (v.kind !== 'service' || PROVIDERS[v.id]?.requiresKey === false))
      .map((v) => ({
        kind: 'connection' as const,
        id: v.id,
        label: v.name,
        status: connectionsForVenue(v.id).length
          ? ('connected' as const)
          : PROVIDERS[v.id]?.requiresKey === false
            ? ('keyless' as const)
            : ('needsKey' as const),
        icon: KIND_ICON.connection,
        logoUrl: v.logoUrl ?? undefined,
        logoFit: v.logoFit
      }))
      .sort((a, b) => STATUS_RANK[a.status] - STATUS_RANK[b.status] || a.label.localeCompare(b.label))
  )

  /** The account's deployed backends: every linkable widget whose active tree is an
   *  app. Status is always 'ready' — the widget is yours; whether its deployment is
   *  live is the Backend tab's business, and a signal from a paused one is just quiet. */
  const backends = computed<LinkSourceCard[]>(() =>
    widgets.value
      .filter((w) => appState.value[w.id]?.isApp ?? recordFacts.value[w.id]?.app)
      .map((w) => ({
        kind: 'backend' as const,
        id: w.id,
        label: w.title,
        status: 'ready' as const,
        icon: KIND_ICON.backend,
        topic: backendTopic(w.id, recordFacts.value[w.id]?.legacyKind)
      }))
  )

  const sources = computed<LinkSourceCard[]>(() => [...connections.value, ...backends.value])

  function sourceFor(kind: AttachmentKind, id: string): LinkSourceCard | undefined {
    return sources.value.find((s) => s.kind === kind && s.id === id)
  }

  /**
   * The widget candidates as the planner sees them, each with a short summary read
   * from its stored record. Capped because the list is account-wide: a busy account
   * would otherwise send hundreds of entries into a routing call that only has to
   * pick one, and the cap keeps the nearest (screen → workspace → other) candidates,
   * which is the order useLinkableWidgets already returns them in.
   */
  async function describeWidgets(limit = 40): Promise<LinkPlanCandidate[]> {
    const shortlist = widgets.value.slice(0, limit)
    const records = await Promise.all(shortlist.map((w) => getWidgetRecord(w.id).catch(() => undefined)))
    return shortlist.map((w: LinkableWidgetEntry, i) => ({
      id: w.id,
      title: w.title,
      scope: w.scope,
      summary: summarize(records[i])
    }))
  }

  /** The source candidates for the planner. Connections that still need a key are
   *  omitted: proposing one would plan a rebuild the widget cannot actually run. */
  function describeSources(): (LinkPlanCandidate & { kind: AttachmentKind })[] {
    return sources.value
      .filter((s) => s.status !== 'needsKey')
      .map((s) => ({ kind: s.kind, id: s.id, title: s.label, scope: s.status }))
  }

  return {
    widgets,
    titleFor,
    connections,
    backends,
    sources,
    sourceFor,
    describeWidgets,
    describeSources,
    load
  }
}
