// SEEDING THE EXAMPLES — putting the built-in widgets the user ASKED FOR on their canvas.
//
// A new account used to open on nothing: two empty workspaces and one prefilled
// composer box. Whether the thing in front of you is any good was a question you had to
// answer by building something yourself, before you had seen a single widget work.
//
// So the onboarding asks one question — what are you into? — as a grid of categories
// (app/onboarding/templateCategories.ts), and this turns the picks into an "Examples"
// workspace: one screen per category, each filled with that category's finished
// widgets, every one carrying the real conversation that built it and its real commit
// history. Open one, read the chat that argued it into shape, edit it, fork it. That is
// the tour that actually teaches the product.
//
// THREE THINGS THIS DELIBERATELY DOES NOT DO:
//
//   It does not touch an account that has already been used — unless asked. The
//   automatic path is gated on `isDefaultLayout()` and on once-per-account:
//   a pile of boxes arriving on a canvas somebody has been working on is vandalism,
//   not a welcome. Settings → General (and the picker it opens) passes `force`.
//
//   It does not download what nobody picked. Each example is its own lazy chunk
//   (starterPackFiles.ts), so ticking "Games" fetches the games and nothing else.
//
//   It does not invent a provenance. Every seeded widget is stamped as the marketplace
//   install it actually is — the official account's published asset, that version, that
//   root — so a user who improves one and publishes it CONTINUES that lineage instead of
//   starting a rival copy of it.

import { createWidgetRecord, getWidgetRecord, newId, setWidgetChat, type WidgetMeta } from '~/widgets/db'
import { remapChatVersions } from '~/widgets/commit'
import { flushOutboxUntilEmpty, outboxJournalHealth, rejectedOutboxWrites } from '~/sync/outbox'
import { copiedLineage } from '~/widgets/lineage'
import { libraryInputFromArtifact } from '~/utils/community/widgetArtifact'
import { starterInstall, starterOrigin, type StarterScreen } from '~/onboarding/starterPack'
import {
  categoryGrid,
  categoryManifest,
  DEFAULT_CATEGORY_IDS,
  normalizeCategoryIds,
  planExampleWorkspaces,
  workspaceManifest
} from '~/onboarding/templateCategories'
import { uniqueName } from '~/marketplace/install'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import type { Database } from '~/types/database.types'
import type { Dashboard, Widget, Workspace } from '~/composables/widgets/useDashboards'
import { isDefaultLayout } from '~/composables/widgets/useDashboards'

/** Replicated per ACCOUNT (see SETTINGS_DOC_KEYS), not per device: the pack is seeded
 *  once for a person, not once on every machine they sign in from. */
export const STARTER_SEEDED_KEY = 'nexow-starter-seeded'

export function useStarterPack() {
  const { t } = useI18n({ useScope: 'global' })
  const dashboards = useDashboards()
  const seeded = usePersistedBooleanState(STARTER_SEEDED_KEY)
  // Shared across every caller, not one flag per component: the run outlives the modal
  // that started it (it closes after a moment and the build carries on), so a second
  // modal instance, or the Settings row that opens it, has to see the same "busy" or
  // the same picks could be added twice.
  const seeding = useState('nexow-starter-seeding', () => false)
  const seedProgress = useExampleSeedProgress()

  /**
   * Which asset each slug means IN THIS DATABASE.
   *
   * The ids bundled with the pack are production's, because that is where it was
   * pulled from. A dev or staging project that ran `starter:seed` published its own
   * copies under different ids, and stamping a user there with an asset id that
   * resolves to nothing would quietly break "where did this come from".
   *
   * Best-effort by design: a failed read (offline, privacy mode, a project with no
   * registry yet) falls back to the bundled ids, because seeding the examples matters
   * more than the precision of their stamp.
   */
  async function resolveRows() {
    try {
      const supabase = useSupabaseClient<Database>()
      // Every enabled row, not only `starter`: the categories draw on the template
      // library too, and those are registered with starter = false.
      const { data } = await supabase
        .from('widget_templates')
        .select('slug, asset_id, root_id, version')
        .eq('enabled', true)
      if (!data?.length) return undefined
      return new Map(data.map((row) => [row.slug, row]))
    } catch {
      return undefined
    }
  }

  /** Write one example's record — code, versions, chat, identity — and return the
   *  canvas entry that points at it. */
  async function materialize(widget: StarterScreen['widgets'][number], at: number): Promise<Widget> {
    const input = libraryInputFromArtifact(widget.artifact)
    const widgetId = newId()
    // No asset means this example has not been published yet (built locally, not
    // seeded to a project). It still arrives — as ordinary local work, which is what
    // it is — rather than carrying a stamp that points nowhere.
    const install = widget.asset ? starterInstall(widget.asset, at) : undefined
    const meta: WidgetMeta | undefined = input.meta
    await createWidgetRecord(
      widgetId,
      input.versions,
      input.activeVersionId,
      meta,
      input.lineage && install ? copiedLineage(input.lineage, install) : input.lineage,
      // Already the published history MINUS the commits arriving as real versions
      // (libraryInputFromArtifact ran ancestryForInstall), so a commit is never listed
      // twice — once as an ancestor and once as itself.
      input.ancestry,
      widget.asset ? starterOrigin(widget.asset, at) : undefined
    )
    // The conversation is the reason the pack exists; write it explicitly, the way an
    // install of a widget published WITH its chat does.
    if (input.chat?.length) {
      // createWidgetRecord re-mints every version id, so a turn's "Widget updated" link is
      // re-pointed through its commit id, as every other copy path does (deployOps).
      const copied = (await getWidgetRecord(widgetId))?.versions ?? []
      await setWidgetChat(widgetId, remapChatVersions(input.chat, input.versions, copied))
    }
    return {
      id: widgetId,
      title: input.title,
      fx: widget.placement.fx,
      fy: widget.placement.fy,
      fw: widget.placement.fw,
      fh: widget.placement.fh
    }
  }

  /**
   * Add the Examples workspace for the picked categories — one screen each. Returns its
   * id, or null when there was nothing to add.
   *
   * `categories` defaults to DEFAULT_CATEGORY_IDS: what someone who skipped the
   * question gets. `force` is the manual path (Settings → General): an existing user
   * asking for examples gets them regardless of the once-per-account flag and
   * regardless of what their canvas looks like, because they asked. `onProgress`
   * reports each category as it is done (built, or skipped because none of its
   * examples could be read), so the onboarding can tick them off as they land.
   */
  async function seedStarterPack(opts?: {
    force?: boolean
    categories?: readonly string[]
    onProgress?: (done: number, total: number) => void
  }): Promise<string | null> {
    if (seeding.value) return null
    if (!opts?.force && (seeded.value || !isDefaultLayout(dashboards.workspaces.value))) return null

    const picks = normalizeCategoryIds(opts?.categories ?? DEFAULT_CATEGORY_IDS)
    if (!picks.length) return null

    seeding.value = true
    try {
      const manifest = categoryManifest(picks)
      const [{ loadStarterScreens }, rows] = await Promise.all([
        import('~/onboarding/starterPackFiles'),
        resolveRows()
      ])

      const at = Date.now()
      const boards: Dashboard[] = []
      // One category at a time: downloading the examples is the slow part, so
      // loading everything up front would hold the progress at zero until the very
      // end. Each category's examples still load in parallel.
      for (const [index, entry] of manifest.screens.entries()) {
        const [screen] = await loadStarterScreens({ screens: [entry] }, rows)
        if (!screen) {
          opts?.onProgress?.(index + 1, manifest.screens.length)
          continue
        }
        // Re-tile to the examples that actually loaded: the manifest laid out the
        // whole category, and one missing folder would otherwise leave a hole.
        const grid = categoryGrid(screen.widgets.length)
        const widgets: Widget[] = []
        for (const [i, widget] of screen.widgets.entries()) {
          widgets.push(await materialize({ ...widget, placement: { slug: widget.slug, ...grid[i]! } }, at))
        }
        boards.push({
          id: newId(),
          name: t(`account.templateCategories.${screen.key}.name`),
          widgets,
          // Laid out deliberately (categoryGrid), so tell the canvas not to re-tile
          // it the first time something is added to the screen.
          handArranged: true
        })
        opts?.onProgress?.(index + 1, manifest.screens.length)
      }
      if (!boards.length) return null

      // DOCS FIRST, LAYOUT LAST. The layout (boxes + titles) and the widget docs (code,
      // versions, chat) travel on different channels with different timers. Adding the
      // workspace before the docs were safe is how a reopened app showed every example as an
      // empty box: the layout landed, the docs did not. Wait until the server has them. If
      // that cannot happen right now (offline) the durable journal still holds them and
      // replays on the next boot, so carry on; but if the server REFUSED them, or even the
      // journal could not be written, nothing would ever arrive: say so instead of adding
      // a workspace of empty boxes.
      const saved = await flushOutboxUntilEmpty()
      if (!saved && (rejectedOutboxWrites().length || outboxJournalHealth().value === 'unsafe')) {
        throw new Error('The examples could not be saved to your account, so none were added')
      }

      // One undo step for the whole pack: a user who doesn't want it presses Ctrl+Z
      // once, not once per widget.
      dashboards.snapshot()
      const workspace: Workspace = {
        id: newId(),
        name: uniqueName(
          t('account.starterPack.workspace'),
          dashboards.workspaces.value.map((w) => w.name)
        ),
        dashboards: boards,
        activeDashboardId: boards[0]!.id,
        ...(manifest.workspace?.icon ? { icon: manifest.workspace.icon } : {})
      }
      dashboards.workspaces.value.push(workspace)
      seeded.value = true
      return workspace.id
    } finally {
      seeding.value = false
    }
  }

  /**
   * The manual "Browse examples" path: one THEMED workspace per group of picked
   * categories (templateCategories.ts → planExampleWorkspaces), each added to the sidebar
   * as soon as ITS widgets are saved, instead of one giant workspace after everything.
   *
   * `firstReady` settles when the first workspace is in (or the run ended without one),
   * so the modal can close early; `done` resolves with every workspace id once the last
   * one is saved. It never switches the active workspace — the caller decides.
   * A workspace whose examples cannot be read or saved is skipped; `done` rejects only
   * when nothing at all could be added.
   *
   * The run is mirrored into useExampleSeedProgress as it goes, which is what the canvas
   * draws its loader and skeletons from, and where the caller reads `failedScreens` to
   * tell a complete run from a partial one.
   */
  function seedExampleWorkspaces(opts: { categories: readonly string[] }): {
    firstReady: Promise<void>
    done: Promise<string[]>
  } {
    const plan = planExampleWorkspaces(opts.categories)
    if (seeding.value || !plan.length) return { firstReady: Promise.resolve(), done: Promise.resolve([]) }
    seeding.value = true
    seedProgress.begin(plan)

    let markFirst!: () => void
    const firstReady = new Promise<void>((resolve) => { markFirst = resolve })

    const done = (async () => {
      const added: string[] = []
      let snapshotTaken = false
      try {
        const [{ loadStarterScreens }, rows] = await Promise.all([
          import('~/onboarding/starterPackFiles'),
          resolveRows()
        ])
        const at = Date.now()
        // Fetch the NEXT workspace's chunks while this one is being written and saved.
        const load = (i: number) => {
          const ws = plan[i]
          return ws ? loadStarterScreens(workspaceManifest(ws), rows).catch(() => [] as StarterScreen[]) : null
        }
        let pending = load(0)
        for (const [index, ws] of plan.entries()) {
          const screens = (await pending) ?? []
          pending = load(index + 1)
          // What of this workspace actually reached the layout: stays empty on every
          // way out below that skips it, so it is settled as failed exactly once.
          let landed: Dashboard[] = []
          try {
            const boards: Dashboard[] = []
            for (const screen of screens) {
              if (!screen.widgets.length) continue
              const grid = categoryGrid(screen.widgets.length)
              const widgets = await Promise.all(
                screen.widgets.map((widget, i) => materialize({ ...widget, placement: { slug: widget.slug, ...grid[i]! } }, at))
              )
              const [categoryId, part] = screen.key.split(':')
              const name = t(`account.templateCategories.${categoryId}.name`)
              boards.push({ id: newId(), name: part ? `${name} ${part}` : name, widgets, handArranged: true })
            }
            if (!boards.length) continue

            // DOCS FIRST, LAYOUT LAST — see seedStarterPack.
            const saved = await flushOutboxUntilEmpty()
            if (!saved && (rejectedOutboxWrites().length || outboxJournalHealth().value === 'unsafe')) continue

            if (!snapshotTaken) {
              dashboards.snapshot() // one undo step for the whole run
              snapshotTaken = true
            }
            const workspace: Workspace = {
              id: newId(),
              name: uniqueName(
                t(`account.starterPack.workspaces.${ws.id}`),
                dashboards.workspaces.value.map((w) => w.name)
              ),
              dashboards: boards,
              activeDashboardId: boards[0]!.id,
              icon: ws.icon
            }
            dashboards.workspaces.value.push(workspace)
            landed = boards
            seeded.value = true
            added.push(workspace.id)
            if (added.length === 1) markFirst()
          } catch {
            // This workspace's examples are lost; carry on with the rest.
          } finally {
            seedProgress.settleWorkspace(ws, landed)
          }
        }
        if (!added.length) throw new Error('No examples could be added')
        return added
      } finally {
        seedProgress.end()
        seeding.value = false
        markFirst()
      }
    })()
    // `done` is consumed by the caller; keep an unobserved rejection from escaping.
    done.catch(() => {})
    return { firstReady, done }
  }

  return { seedStarterPack, seedExampleWorkspaces, seeded, seeding }
}
