// Everything this widget could be wired to, in one place: the other widgets
// (via useLinkableWidgets), the user's data Connections, their Bots and their
// Agents. Until this, the Links tab computed the source cards inline in
// LinksSourcePicker, so nothing else could see them — and the natural-language
// composer needs exactly that list to resolve "the price bot" to an id.
//
// Two mechanisms still sit behind these cards (a widget pick creates a Link with
// glue code; a source pick stages a WidgetAttachment for a rebuild — see
// attachmentDb.ts), but discovering them is one surface now, not two tabs.

import { computed } from 'vue'
import { PROVIDERS } from '~/connections'
import { getCatalog } from '~/connections/connectionCatalog'
import { useConnections } from '~/composables/connections/useConnections'
import { useBots } from '~/composables/bots/useBots'
import { useAgents } from '~/composables/agents/useAgents'
import { useLinkableWidgets, type LinkableWidgetEntry } from '~/composables/links/useLinkableWidgets'
import { getWidgetRecord } from '~/widgets/db'
import type { AttachmentKind } from '~/widgets/db/attachmentDb'

/** Whether a source is usable right now. Connections are the only kind that can
 *  be listed but not yet reachable; bots and agents you own are always 'ready'. */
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
  agent: 'i-lucide-brain-circuit'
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
  const botsStore = useBots()
  const agentsStore = useAgents()

  /** Populate the three stores this reads. Safe to call from every consumer — the
   *  Links tab opens this composable more than once (hub + composer) and neither
   *  should cost a second Supabase listing. Connections are single-flight already;
   *  bots and agents keep their own `loaded` flag and refresh themselves after that
   *  (realtime channel / replicator applier), so a first-load check is enough. */
  async function load(): Promise<void> {
    await Promise.all([
      ensureConnections(),
      botsStore.loaded.value ? Promise.resolve() : botsStore.load(),
      agentsStore.loaded.value ? Promise.resolve() : agentsStore.load()
    ])
  }

  const connections = computed<LinkSourceCard[]>(() =>
    getCatalog()
      .filter((v) => v.available && (v.kind !== 'service' || PROVIDERS[v.id]?.requiresKey === false))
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

  const bots = computed<LinkSourceCard[]>(() =>
    botsStore.bots.value.map((b) => ({
      kind: 'bot' as const,
      id: b.id,
      label: b.title,
      status: 'ready' as const,
      icon: KIND_ICON.bot
    }))
  )

  const agents = computed<LinkSourceCard[]>(() =>
    agentsStore.agents.value.map((a) => ({
      kind: 'agent' as const,
      id: a.id,
      label: a.name,
      status: 'ready' as const,
      icon: a.icon || KIND_ICON.agent,
      accent: a.accent
    }))
  )

  const sources = computed<LinkSourceCard[]>(() => [...connections.value, ...bots.value, ...agents.value])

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
    bots,
    agents,
    sources,
    sourceFor,
    describeWidgets,
    describeSources,
    load
  }
}
