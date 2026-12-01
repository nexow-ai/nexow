// The CopilotToolDeps assembly, extracted from useCopilot so the Agents Test tab
// can drive the SAME real app capabilities (connections, widgets, trading — with
// the structural order-confirm gate) through its own tool loop. This is the one
// place tool deps are wired to composables; the bodies moved here mechanically
// from useCopilot.buildDeps() and must stay behavior-identical for both callers.

import { getWidgetRecord, getWidgetState } from '~/widgets/db'
import { PROVIDERS, defaultProviderFor } from '~/connections'
import { useConnections } from '~/composables/connections/useConnections'
import { useDashboards } from '~/composables/widgets/useDashboards'
import { useWidgetView } from '~/composables/widgets/useWidgetView'
import { useOrderConfirm } from '~/composables/widgets/useOrderConfirm'
import { useLinks } from '~/composables/links/useLinks'
import { activeLinkCode } from '~/widgets/db/linkDb'
import type { CopilotProviderCard, CopilotToolDeps } from '~/copilot/copilotTools'
import { useCopilotAppDeps } from '~/composables/copilot/useCopilotAppDeps'
import { generateMedia } from '~/ai/media'
import { DEFAULT_MODELS, parseModelRef, NEXOW_SOURCE } from '~/ai/models'
import { useAiDefaults } from '~/composables/ai/useAiModel'
import { recordUsage } from '~/composables/account/useUsage'
import { zeroUsage } from '~/codegen/usage'

export function useCopilotToolDeps() {
  const nuxtApp = useNuxtApp()
  /**
   * The widget-builder chat, loaded on the turn that actually builds.
   *
   * useWidgetChat pulls the whole codegen stack behind it — the Anthropic client, the
   * tool loop, the API-spec tool and the ~140KB builder prompt — and this module is
   * reachable from the boot path (the Copilot composable is set up with the app). A
   * static import therefore put all of it in the entry chunk, parsed on every boot, so
   * that a tool nobody has invoked could be ready. It is loaded here instead, on the
   * one call that needs it, and re-entered with the Nuxt context the import boundary
   * loses (useWidgetChat reaches for useState).
   */
  async function widgetChatFor(widgetId: string) {
    const { useWidgetChat } = await import('~/composables/widgets/useWidgetChat')
    return nuxtApp.runWithContext(() => useWidgetChat(() => widgetId))
  }

  const dashboards = useDashboards()
  const widgetView = useWidgetView()
  const orderConfirm = useOrderConfirm()
  const linksStore = useLinks()
  const conns = useConnections()
  const appDeps = useCopilotAppDeps()

  function toCopilotProviderCards(): CopilotProviderCard[] {
    return conns.providerInfo().map((c) => ({
      id: c.id,
      name: c.name,
      connected: c.connected,
      description: c.description,
      capabilities: {
        data: c.capabilities?.data ?? false,
        account: c.capabilities?.account ?? false,
        trading: c.capabilities?.trading ?? false,
        query: c.capabilities?.query ?? false,
        vector: c.capabilities?.vector ?? false,
        social: c.capabilities?.social ?? false,
        options: c.capabilities?.options ?? false,
        economy: c.capabilities?.economy ?? false,
        rest: c.capabilities?.rest ?? false,
        http: c.capabilities?.http ?? false
      },
      spec: c.spec
    }))
  }

  function connectionsSummary(): string {
    const cards = toCopilotProviderCards().filter((c) => c.connected)
    if (!cards.length) return ''
    return cards.map((c) => `- ${c.id} (${c.name}): ${Object.entries(c.capabilities).filter(([, v]) => v).map(([k]) => k).join(', ')}`).join('\n')
  }
  function widgetsSummary(): string {
    const widgets = dashboards.activeDashboard.value?.widgets ?? []
    if (!widgets.length) return ''
    return widgets.map((w) => `- ${w.id}: ${w.title}`).join('\n')
  }

  /** Make sure connections are hydrated before a run resolves venues. */
  function ensureConnectionsLoaded(): Promise<unknown> {
    return conns.ensureLoaded()
  }

  /**
   * `app` adds the `app` group's deps (operate the app itself) — only for the Copilot's
   * own turns, never the Agents test tab. `signal` withdraws any confirmation those
   * tools leave open when the turn is stopped or abandoned.
   */
  const aiDefaults = useAiDefaults()
  function buildDeps(opts: { app?: boolean, signal?: AbortSignal, conversationId?: string } = {}): CopilotToolDeps {
    async function sendWidgetTurn(chat:Awaited<ReturnType<typeof widgetChatFor>>,text:string){
      opts.signal?.throwIfAborted()
      const stop=()=>{chat.stop()}
      opts.signal?.addEventListener('abort',stop,{once:true})
      try {
        // Sent as the Copilot's own turn: kept in the widget's thread, labelled as such.
        const result=await chat.send(text,{via:'copilot'})
        opts.signal?.throwIfAborted()
        return result
      } finally {opts.signal?.removeEventListener('abort',stop)}
    }
    return {
      ...(opts.app ? { app: appDeps.buildAppDeps({ signal: opts.signal, conversationId: opts.conversationId }) } : {}),
      // Nexow models only: the default when it is one, else the catalog's.
      generateMedia: async (req) => {
        const pick = parseModelRef(aiDefaults[req.kind].value)
        const model = req.model ?? (pick.source === NEXOW_SOURCE ? pick.model : DEFAULT_MODELS[req.kind])
        const media = await generateMedia({ ...req, model }, { signal: opts.signal })
        void recordUsage({ kind: 'media', mode: 'platform', model, label: req.prompt, usage: zeroUsage(), credits: media.credits })
        useCredits().refresh()
        return { url: media.url, model, credits: media.credits }
      },
      providerInfo: toCopilotProviderCards,
      runtimeConnFor: (venueId, opts) => conns.runtimeConnFor(venueId, opts),
      providers: PROVIDERS,
      connectedVenueIds: () => Array.from(new Set(Object.values(conns.connections.value).map((c) => c.venueId))),
      defaultProviderFor,
      listWidgets: () => (dashboards.activeDashboard.value?.widgets ?? []).map((w) => ({
        id: w.id,
        title: w.title,
        geom: w.groupId ? undefined : { fx: w.fx, fy: w.fy, fw: w.fw, fh: w.fh }
      })),
      getWidgetState,
      getWidgetRecord,
      // Gapless: a model's fractions are read as intent and the whole screen is
      // re-tiled from them, so an AI-composed dashboard never has holes between
      // cards or overlapping boxes (see useDashboards.arrangeWidgets). An explicit
      // arrange_widgets call IS the user asking, so it composes a hand-arranged
      // screen too — and hands automatic tidying back on.
      arrangeWidgets: (items) =>
        dashboards.arrangeWidgets(items, dashboards.activeDashboard.value?.id, { gapless: true }),
      tidyLayout: () => dashboards.tidyLayout(dashboards.activeDashboard.value?.id),
      listLinks: async () => {
        await linksStore.load()
        return linksStore.links.value.map((l) => ({
          id: l.id,
          title: l.title,
          sourceWidgetId: l.sourceWidgetId,
          targetWidgetId: l.targetWidgetId,
          bidirectional: l.bidirectional,
          enabled: l.enabled,
          hasCode: !!activeLinkCode(l)
        }))
      },
      linkWidgets: async (sourceWidgetId, targetWidgetId, opts) => {
        // Links may span screens: validate against every screen's widgets.
        const all = dashboards.dashboards.value.flatMap((d) => d.widgets)
        for (const id of [sourceWidgetId, targetWidgetId]) {
          if (!all.some((w) => w.id === id)) throw new Error(`No widget with id ${id} — check the ids with list_widgets.`)
        }
        // create() UPSERTS on the pair, so this may hand back a wire the user already
        // has — with working code and a version history. Only a wire made by THIS call
        // may be rolled back below; deleting a pre-existing one because a re-generation
        // failed destroyed the user's wiring to undo an edit that never landed.
        const existed = !!linksStore.findBetween(sourceWidgetId, targetWidgetId)
        const link = await linksStore.create({
          sourceWidgetId,
          targetWidgetId,
          bidirectional: opts.bidirectional,
          title: opts.title
        })
        // A link without generated code routes nothing — generation is the point.
        const generated = await linksStore.generate(link.id, opts.prompt)
        if (!generated?.savedVersion) {
          const reason = linksStore.error.value?.trim()
          if (!existed) await linksStore.remove(link.id).catch(() => {})
          throw new Error(reason ? `Link generation failed: ${reason}` : 'Link generation did not produce code')
        }
        // Naming is for a NEW wire; an existing one keeps the title it has, which may be
        // one the user chose (create() leaves it alone for the same reason).
        if (!opts.title && !existed) {
          const auto = await linksStore.generateTitle(opts.prompt).catch(() => '')
          if (auto) await linksStore.rename(link.id, auto)
        }
        const titleOf = (id: string) => all.find((w) => w.id === id)?.title ?? id
        // The wire as saved: an existing one keeps its own endpoints, which may be this
        // call's pair the other way round.
        const saved = linksStore.get(link.id) ?? link
        return {
          id: link.id,
          title: saved.title,
          sourceTitle: titleOf(saved.sourceWidgetId),
          targetTitle: titleOf(saved.targetWidgetId),
          bidirectional: saved.bidirectional,
          updated: existed
        }
      },
      listScreens: () => {
        const activeId = dashboards.activeDashboard.value?.id
        return dashboards.dashboards.value.map((d) => ({
          id: d.id,
          name: d.name,
          active: d.id === activeId,
          widgetCount: d.widgets.length
        }))
      },
      createScreen: (name) => {
        const d = dashboards.addDashboard()
        if (name) dashboards.renameDashboard(d.id, name)
        return { id: d.id, name: name || d.name }
      },
      switchScreen: (idOrName) => {
        const list = dashboards.dashboards.value
        const needle = idOrName.trim().toLowerCase()
        const d = list.find((d) => d.id === idOrName) ?? list.find((d) => d.name.trim().toLowerCase() === needle)
        if (!d) throw new Error(`No screen "${idOrName}". Screens: ${list.map((s) => `"${s.name}"`).join(', ')}.`)
        dashboards.setActive(d.id)
        return { id: d.id, name: d.name }
      },
      // Build through a widget-CHAT turn bound to the REAL new id. In platform mode
      // that records a durable widget_build_jobs row: if the browser closes mid-build
      // the widgets:build sweep finishes it server-side and it lands on the canvas on
      // reload. Each build is id-isolated (its own useWidgetChat/useWidgetGeneration
      // state), so parallel conversations build without racing — no shared lock needed.
      createWidget: async (prompt, title, size, onShell, createOpts) => {
        opts.signal?.throwIfAborted()
        const text = prompt.trim()
        if (!text) throw new Error('A widget prompt is required')
        // An explicit screen (parallel builds of one dashboard) wins over whatever is
        // active NOW — the user may have switched screens since the call was made.
        // Dashboard ops act on the active workspace, so bring the screen's up first.
        const screenId = createOpts?.screenId
        if (screenId) {
          const home = dashboards.workspaces.value.find((ws) => ws.dashboards.some((x) => x.id === screenId))
          if (!home) throw new Error('The screen to build on no longer exists')
          if (home.id !== dashboards.activeWorkspaceId.value) dashboards.setActiveWorkspace(home.id)
        }
        const d = screenId
          ? dashboards.dashboards.value.find((x) => x.id === screenId)
          : dashboards.activeDashboard.value
        if (!d) throw new Error('No active dashboard to add a widget to')
        const before = new Set(d.widgets.map((w) => w.id))
        const added = dashboards.addWidget(d.id, { size })
        if (!added) throw new Error('Could not add a widget to the current dashboard')
        const created = [...d.widgets].reverse().find((w) => !before.has(w.id))
        if (!created) throw new Error('Could not create the widget')
        // The shell is on the canvas — hand its id back NOW so the Copilot step can
        // start showing the code as it is written, instead of a spinner and then a
        // finished JSON result. Everything below is the (slow) build itself.
        onShell?.({ id: created.id, title: created.title })
        // Compose the screen around it immediately, so the widget is WRITTEN at the
        // size it will keep — the boxes glide apart while the code streams in,
        // instead of the whole screen jumping once the build lands.
        dashboards.tidyLayout(d.id)
        // Open the widget on its chat: the prompt the Copilot sends lands there as a
        // turn, and the build streams under it — not a box that just "thinks".
        widgetView.set(created.id, 'prompt')
        const chat = await widgetChatFor(created.id)
        opts.signal?.throwIfAborted()
        // Name the box up front so it doesn't read "Untitled" while it builds.
        // generateTitle is its own AI round trip (its own credit gate + Anthropic
        // call) — started here ALONGSIDE chat.send below, not awaited in front of
        // it, so the code stream's first line no longer waits on the name finishing
        // first. Both are awaited together below: the widget's title still lands
        // before createWidget returns (nothing downstream has to guess whether
        // naming raced ahead of the caller reading `res.title`), but naming a slow
        // widget no longer costs it a slower first line of code too.
        if (title) dashboards.updateWidget(d.id, created.id, { title })
        const namePromise = title
          ? Promise.resolve()
          : chat.generateTitle(text)
              .then((auto) => { if (auto && !opts.signal?.aborted) dashboards.updateWidget(d.id, created.id, { title: auto }) })
              .catch(() => {})
        if (createOpts?.background) {
          // Started, not awaited: the build is the widget's own durable turn (a
          // widget_build_jobs row in platform mode), so it finishes — and lands on every
          // device — whether or not this Copilot turn is still around. A failed build
          // stays visible in the widget's own chat; it must not fail the Copilot turn.
          void sendWidgetTurn(chat,text)
            .then((built) => {
              if (built?.builtVersion) widgetView.set(created.id, 'ui')
              else if (chat.messages.value.some((m) => m.role === 'assistant' && !m.error && m.content.trim())) widgetView.set(created.id, 'prompt')
            })
            .catch((err) => console.warn('[copilot] background widget build failed', err))
          return { id: created.id, title: title ?? created.title }
        }
        const [built] = await Promise.all([sendWidgetTurn(chat,text), namePromise])
        if (!built?.builtVersion) {
          // Two very different outcomes reach here. The widget agent legitimately
          // replies with a CLARIFYING QUESTION instead of building (send() returns
          // { builtVersion: false }) — that is a live conversation, not a failure, so
          // removing the widget would destroy the question and the user's own turn
          // along with it. Only tear the shell down when nothing was persisted at all.
          const reason = chat.error.value?.trim()
          const asked = chat.messages.value.some((m) => m.role === 'assistant' && !m.error && m.content.trim())
          if (asked) {
            const question = [...chat.messages.value].reverse().find((m) => m.role === 'assistant' && m.content.trim())
            widgetView.set(created.id, 'prompt')
            return {
              id: created.id,
              title: d.widgets.find((w) => w.id === created.id)?.title ?? created.title,
              question: question?.content.trim(),
              // The widget agent already produced the answers (parseAssistantOptions
              // splits them off the reply). Carrying them up is what lets the Copilot
              // timeline offer buttons instead of a question the user must retype.
              options: question?.options
            }
          }
          // On a disconnect this line never runs — the reload path leaves the shell
          // for the sweep to fill.
          await dashboards.removeWidget(d.id, created.id)
          throw new Error(reason ? `Widget generation failed: ${reason}` : 'Widget generation did not produce code')
        }
        widgetView.set(created.id, 'ui')
        return { id: created.id, title: d.widgets.find((w) => w.id === created.id)?.title ?? created.title }
      },
      refineWidget: async (widgetId, prompt) => {
        opts.signal?.throwIfAborted()
        const text = prompt.trim()
        if (!text) throw new Error('A refine prompt is required')
        const all = dashboards.dashboards.value.flatMap((d) => d.widgets)
        const target = all.find((w) => w.id === widgetId)
        if (!target) throw new Error(`No widget with id ${widgetId} — check the ids with list_widgets.`)
        const chat = await widgetChatFor(widgetId)
        widgetView.set(widgetId, 'prompt')
        const built = await sendWidgetTurn(chat,text)
        if (!built?.builtVersion) {
          const reason = chat.error.value?.trim()
          throw new Error(reason ? `Widget refine failed: ${reason}` : 'Widget refine did not produce code')
        }
        widgetView.set(widgetId, 'ui')
        return { id: widgetId, title: target.title }
      },
      // Copilot trades are what the user ASKED for, so Kwami may take a spoken yes for
      // them (after reading the order back). Widget-raised requests never carry this.
      requestOrderConfirm: (req) =>
        orderConfirm.requestOrderConfirm({ ...req, origin: 'copilot', voiceConfirmable: true }, { signal: opts.signal })
    }
  }

  return { buildDeps, connectionsSummary, widgetsSummary, ensureConnectionsLoaded }
}
