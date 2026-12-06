// What a widget chat turn is built from (pinned connections, the current tree, capability
// cards and the doc index), the prompt-cache pre-warm that sends the same prefix early, and
// publishing the API a turn declared. Part of useWidgetChat.

import { useWidgetApi } from '~/composables/widgets/useWidgetApi'
import type { WidgetApiPublishAttempt, useWidgetApiPublishAttempts } from '~/composables/widgets/useWidgetDeployAttempts'
import { totalTokens } from '~/codegen/usage'
import { buildChatTurnParts } from '~/codegen/widgetPrompt'
import { turnModel } from '~/codegen/config'
import { recordUsage } from '~/composables/account/useUsage'
import { scannableCode, versionFiles, type WidgetFile } from '~/widgets/files'
import { flushOutbox } from '~/sync/outbox'
import { isCloudMode } from '~/sync/mode'
import { widgetCollabId } from '~/sync/collabRouting'
import type { useWidgetChatPrefs } from '~/composables/widgets/useWidgetChatPrefs'
import type { useWidgetAI } from '~/composables/codegen/useWidgetAI'
import type { useConnections } from '~/composables/connections/useConnections'
import type { useWidgetBuildState } from '~/composables/widgets/useWidgetBuildJobs'
import type { useWidgetVersions } from '~/composables/widgets/useWidgetVersions'
import type { useApiKey } from '~/composables/codegen/useApiKey'
import type { useWidgetGeneration } from '~/composables/codegen/useWidgetGeneration'
import { resolvePinned, widenContextVenues } from './chatHelpers'

export interface ChatTurnContextContext {
  widgetId: () => string
  generating: ReturnType<typeof useWidgetGeneration>['generating']
  ai: ReturnType<typeof useWidgetAI>
  versions: ReturnType<typeof useWidgetVersions>
  prefs: ReturnType<typeof useWidgetChatPrefs>['prefs']
  builds: ReturnType<typeof useWidgetBuildState>
  providerInfo: ReturnType<typeof useConnections>['providerInfo']
  connectedVenueDocs: ReturnType<typeof useConnections>['connectedVenueDocs']
  venueBriefs: ReturnType<typeof useConnections>['venueBriefs']
  venueDocs: ReturnType<typeof useConnections>['venueDocs']
  allConnections: ReturnType<typeof useConnections>['connections']
  defaultConnectionForVenue: ReturnType<typeof useConnections>['defaultConnectionForVenue']
  nuxtApp: ReturnType<typeof tryUseNuxtApp>
  apiAttempts: ReturnType<typeof useWidgetApiPublishAttempts>
  aiModel: ReturnType<typeof useApiKey>['model']
  aiMode: ReturnType<typeof useApiKey>['mode']
}

export function createChatTurnContext(x: ChatTurnContextContext) {
  const { widgetId, generating, ai, versions, prefs, builds, providerInfo, connectedVenueDocs, venueBriefs, venueDocs, allConnections, defaultConnectionForVenue, nuxtApp, apiAttempts, aiModel, aiMode } = x

  /** The owner's connections, as the publish planner reads them (see PublicApiSection). */
  const publishConnections = () => Object.values(allConnections.value).map((c) => ({
    id: c.id,
    venueId: c.venueId,
    label: c.label,
    isDefault: defaultConnectionForVenue(c.venueId)?.id === c.id
  }))

  /**
   * The context a turn about `text` is built from: the pinned connections, the current
   * tree, the capability cards with briefs, and the reference-doc index. Shared by send()
   * and prewarm(), so the stable block a pre-warm caches is the one the turn then sends.
   */
  async function turnContext(text: string) {
    const pinnedIds = prefs.value.venueIds
    // A pinned id is a venue OR one entry of the keyless Public APIs directory
    // (`public_apis:<slug>`, see publicApiDirectory). A directory entry has no venue
    // record, so without this it reached the model as a bare slug — the picker let
    // the user name the API and the prompt then said nothing about it. Resolving it
    // hands over what the directory actually knows: what it serves and where its
    // documentation is.
    const pinned = await resolvePinned(pinnedIds)
    let currentCode = ''
    let currentFiles: WidgetFile[] = []
    let providersWithBriefs: ReturnType<typeof providerInfo> = []
    let docIndex: ReturnType<typeof connectedVenueDocs> = []
    try {
      await versions.refresh()
      currentCode = versions.activeVersion.value?.code ?? ''
      // The tree the model edits. A legacy widget reads as one index.js, so the prompt
      // and the tools describe the same repo either way.
      currentFiles = versionFiles(versions.activeVersion.value)
      // WHICH VENUES THIS CONVERSATION IS ABOUT — accumulated, not recomputed.
      //
      // The relevance match runs over the user's message AND the current module, both
      // of which change every turn, so the matched set moves for reasons that have
      // nothing to do with what the user connected: it moves the first time a widget
      // HAS any code at all (turn 1 matches against an empty string, turn 2 against a
      // module), and again whenever the wording shifts. Those venues' briefs and doc
      // index are the bulk of the cacheable prefix, so recomputing them per turn threw
      // the cache away on exactly the turns it was meant to serve — and a miss here is
      // not neutral, it re-WRITES ~112KB at 1.25x to build an entry the next turn will
      // miss just as badly.
      //
      // Unioning instead makes the set grow-only: it still picks up a venue the moment
      // the conversation needs one (nothing is withheld from the model), but it never
      // drops one just because this turn's phrasing stopped mentioning it. So the
      // prefix changes when the conversation genuinely widens — once, and then holds —
      // instead of on every turn.
      // Every file, not the entry: a `provider:` named only in lib/data.js has to pull
      // that venue's brief and docs exactly as one in index.js does.
      const relevantTo = `${text}\n${scannableCode(versions.activeVersion.value)}`
      const venueIds = widenContextVenues(widgetId(), [
        ...connectedVenueDocs(relevantTo).map((d) => d.id),
        ...pinnedIds
      ])
      const providers = providerInfo()
      const briefs = await venueBriefs(venueIds)
      const briefById = new Map(briefs.map((b) => [b.id, b.brief]))
      providersWithBriefs = providers.map((p) => (briefById.has(p.id) ? { ...p, brief: briefById.get(p.id) } : p))
      docIndex = venueDocs(venueIds)
    } catch (err) {
      // Keep whatever we did get. providerInfo() is synchronous and cheap, so retry
      // it alone — losing the capability cards would make the model forget every
      // connection the user has.
      console.warn('[nexow] widget chat context assembly failed — building without venue docs', err)
      try {
        providersWithBriefs = providerInfo()
      } catch {
        providersWithBriefs = []
      }
    }

    return { pinned, currentCode, currentFiles, providersWithBriefs, docIndex }
  }

  /**
   * Pre-warm the prompt cache for the turn the user is typing.
   *
   * The first turn of a session — or the first after a pause longer than the 5-minute
   * prompt cache — reprocesses its whole ~60k-token prefix before the first token
   * (measured 7.1 s, against ~1 s warm), which is most of the "it takes forever to start"
   * wait. The composer calls this while the user types; it caches the exact prefix the
   * turn will send, so by the time they press send the turn starts warm.
   *
   * At most once per prefix per cache lifetime. A pre-warm the user follows with a send
   * costs nothing extra (the turn reads the entry instead of writing it); one they
   * abandon costs that one cache write.
   */
  const PREWARM_TTL_MS = 4 * 60_000
  let warmed: { key: string; at: number } | null = null
  async function prewarm(draft: string): Promise<void> {
    const t = draft.trim()
    // Nothing to warm yet; a turn already running (its own rounds keep the cache warm);
    // or a shared screen, where the host pays for turns and a guest's draft must not.
    if (t.length < 3 || generating.value || builds.value[widgetId()] || widgetCollabId(widgetId())) return
    try {
      const ctx = await turnContext(t)
      const { stable } = buildChatTurnParts({
        text: t,
        previousCode: ctx.currentCode,
        previousFiles: ctx.currentFiles,
        providers: ctx.providersWithBriefs,
        docIndex: ctx.docIndex,
        pinned: ctx.pinned
      })
      const p = prefs.value
      // Everything the cached prefix depends on: transport, model, thinking/effort, tools.
      const key = [aiMode.value, aiModel.value, p.reasoningLevel, p.webSearch, stable].join('\u0000')
      if (warmed?.key === key && Date.now() - warmed.at < PREWARM_TTL_MS) return
      // Claimed BEFORE the call and kept on failure: a 402 or an outage must not be
      // retried on every keystroke. The turn then simply starts cold, as it did before.
      warmed = { key, at: Date.now() }
      const usage = await ai.prewarm({
        stable,
        fast: p.reasoningLevel === 'fast',
        deepThink: p.reasoningLevel === 'deep',
        webSearch: p.webSearch
      })
      if (usage && totalTokens(usage) > 0) {
        const { billingModel } = turnModel(aiModel.value)
        void recordUsage({ kind: 'widget', mode: aiMode.value, model: billingModel, widgetId: widgetId(), label: 'warm build cache', usage })
      }
    } catch {
      /* best-effort: nothing breaks without a warm cache */
    }
  }

  /**
   * Put the API this turn declared online. Never for a guest on someone else's screen or a
   * local-only widget, and it never fails the turn: what it could not do is on the result card,
   * with the reason and a button.
   */
  async function publishBuiltApi(saved: Promise<void>): Promise<void> {
    const id = widgetId()
    if (!isCloudMode() || widgetCollabId(id)) return
    const set = (attempt: WidgetApiPublishAttempt) => { apiAttempts.value = { ...apiAttempts.value, [id]: attempt } }
    set({ state: 'publishing' })
    try {
      await saved
      await flushOutbox().catch(() => false)
      const widgetApi = await (nuxtApp ? nuxtApp.runWithContext(() => useWidgetApi(widgetId)) : useWidgetApi(widgetId))
      await widgetApi.load()
      const out = await widgetApi.publish(publishConnections(), { hold: true })
      if (out.ok) set({ state: 'published', held: out.held })
      else set({ state: 'refused', issues: out.issues.map((i) => (i.at ? `${i.at}: ${i.message}` : i.message)) })
    } catch (err) {
      set({ state: 'refused', issues: [err instanceof Error ? err.message : String(err)] })
    }
  }

  return { turnContext, prewarm, publishBuiltApi }
}
