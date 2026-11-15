<script setup lang="ts">
// The Links tab hub: say what you want in plain language, see what this widget is
// already wired to, or browse everything it could be wired to and pick it yourself.
//
// The picker used to be split across two sub-tabs — "Widgets" and "Sources" — which
// meant half your inventory was always hidden behind a toggle you had to know to
// press, and a widget alone on its screen showed an empty grid with no hint that
// bots, agents and connections existed at all. They share one search box and one row
// of kind filters now; "All" really does show everything.
//
// Order matters here: "My wiring" sits at the TOP (under the dismissible intro).
// It used to live under the radial map and the composer — both fixed-height — so
// the one list you come back to manage (disable this, remove that) started below
// the fold on a normal widget box, while the diagram and the prompt greeted you
// every time. The picker stays last: you only need it when adding something new.
//
// Two genuinely different mechanisms still live behind that one picker:
//   - Widgets: an AI-generated glue Link (see LinksTabEditor).
//   - Sources (Connections/Bots/Agents): a lightweight WidgetAttachment (no glue
//     code) that only exists after an AI rebuild teaches this widget's OWN code to
//     use it (see LinksRebuildBar). Staged, not automatic.
// The natural-language composer picks between them for you (see LinksNlComposer);
// the picker still lets you choose directly, and marks what is already wired so a
// second pick reads as "you have this" rather than silently repeating the first.
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { useLinkInventory } from '~/composables/links/useLinkInventory'
import { useWidgetAttachments } from '~/composables/links/useWidgetAttachments'
import { useWidgetConnections } from '~/composables/widgets/useWidgetConnections'
import { useWidgetConnectionRows } from '~/composables/widgets/useWidgetConnectionRows'
import type { LinkPlanAttach, LinkPlanLink } from '~/codegen/linkPlanContract'
import type { Link } from '~/widgets/db/linkDb'
import type { AttachmentKind, StagedAttachment, WidgetAttachment } from '~/widgets/db/attachmentDb'
import type { LinksRadialEdge, LinksRadialNode } from './radialTypes'
import { WIRING_CENTER_ID } from '~/utils/links/wiringGraph'
import { usePersistedBooleanState } from '~/composables/ui-chrome/usePersistedState'
import { useWidgetThumbnails } from '~/composables/widgets/useWidgetThumbnails'
import { useWireActivity, type WireActivity } from '~/composables/links/useWidgetBus'
import { useRelativeTime } from '~/composables/ui-chrome/useRelativeTime'

const props = defineProps<{
  widgetId: string
  widgetTitle: string
  /** The SELECTED version's whole source (see `scannableCode`), statically scanned for
   *  the data sources this build reads. Empty before the widget has any code. */
  versionCode?: string
  /** A link that was just generated — mark it and scroll it into view, so returning
   *  from the editor lands on the row you made rather than wherever the list was. */
  highlightId?: string | null
}>()
const emit = defineEmits<{
  edit: [id: string]
  /** A link was created from a sentence — open it and generate straight away. */
  autoGenerate: [id: string, prompt: string]
}>()

const { t, locale } = useI18n({ useScope: 'global' })

// The "What are Wires?" card. Collapsed by default — once you know what a
// wire is, ~170px of onboarding is just fold standing in front of the list.
// The "?" it leaves behind opens it again. Device-local, like the other
// panel preferences; anyone who already dismissed/opened it keeps that.
const introOpen = usePersistedBooleanState('nexow-wires-intro', false)

// The tab is split in three panes so it stops being one long scroll: what is wired, the
// picker to wire more, and the sentence box. Which one opens is not remembered — it follows
// the widget: wired things first, the picker when there is nothing yet. A pick the user made
// wins until something is created, which sends them back to the wiring they just made.
type WiresPane = 'wiring' | 'browse' | 'describe'
const picked = ref<WiresPane | null>(null)
const pane = computed<WiresPane>(() => picked.value ?? (hasWiring.value ? 'wiring' : 'browse'))
const PANES: { key: WiresPane, labelKey: string, icon: string }[] = [
  { key: 'wiring', labelKey: 'links.paneWiring', icon: 'i-lucide-cable' },
  { key: 'browse', labelKey: 'links.paneBrowse', icon: 'i-lucide-search' },
  { key: 'describe', labelKey: 'links.paneDescribe', icon: 'i-lucide-sparkles' }
]
const links = useLinks()
const attachmentsStore = useWidgetAttachments()
const widgetConn = useWidgetConnections()
const inventory = useLinkInventory(() => props.widgetId)
const { titleFor } = inventory
const { pictureFor, loadThumbnails } = useWidgetThumbnails()

/** Gates the "this bot no longer exists" verdict below: before the bots/agents stores
 *  have answered, EVERY attachment looks dangling. */
const inventoryReady = ref(false)

/**
 * Decoration is the first thing to give when the panel is short.
 *
 * A widget box is often only ~380px of usable panel, and the radial map and the
 * empty-state illustration are ~170px EACH. Measured in the real inspector, that put
 * the picker's own search box below the fold at every panel size tested: opening Links
 * showed a diagram and a text box, and both the wiring list and the thing you came to
 * pick from started off screen. The panel can't answer a height container query
 * (`.widget-panel` is an inline-size container), so this measures the scroll surface
 * and drops the art when it can't be afforded.
 */
const scrollerEl = ref<HTMLElement | null>(null)
const ROOMY_PX = 460
const roomy = ref(true)
let sizeObserver: ResizeObserver | null = null

onMounted(async () => {
  if (scrollerEl.value && typeof ResizeObserver !== 'undefined') {
    sizeObserver = new ResizeObserver(([entry]) => {
      roomy.value = (entry?.contentRect.height ?? ROOMY_PX) >= ROOMY_PX
    })
    sizeObserver.observe(scrollerEl.value)
  }
  // The attachments store is a useState singleton that nothing else populates — without
  // this load() every attachment (and the radial map's picture of them) silently
  // disappeared on a reload while the rows sat safely in the database.
  await Promise.all([attachmentsStore.load(), inventory.load(), loadThumbnails()])
  inventoryReady.value = true
  void healLabels()
  // Seeds the venue list persisted on the widget head, so connections the widget
  // uses are listed the moment the tab opens rather than only after it has been
  // mounted somewhere and re-issued a request. Deliberately NOT awaited above:
  // `inventoryReady` gates the "no bots yet" verdict, and hanging that on an
  // unrelated read would resurrect exactly the bug that gate exists to prevent.
  void widgetConn.hydrateFor(props.widgetId)
})

onBeforeUnmount(() => sizeObserver?.disconnect())

watch(() => props.highlightId, async (id) => {
  if (!id) return
  picked.value = 'wiring'
  await nextTick()
  scrollerEl.value?.querySelector<HTMLElement>(`[data-link-id="${id}"]`)?.scrollIntoView?.({ block: 'nearest' })
}, { immediate: true })

type KindFilter = 'all' | 'widget' | AttachmentKind

const FILTERS: { key: KindFilter, labelKey: string, icon: string }[] = [
  { key: 'all', labelKey: 'links.filterAll', icon: 'i-lucide-grid-2x2' },
  { key: 'widget', labelKey: 'links.filterWidgets', icon: 'i-lucide-layout-dashboard' },
  { key: 'connection', labelKey: 'links.filterConnections', icon: 'i-lucide-plug' },
  { key: 'backend', labelKey: 'links.filterBackends', icon: 'i-lucide-server' },
  // The pre-conversion kinds: an attachment made before bots and agents became
  // widgets keeps its kind, so the chip stays until the last one is gone.
  { key: 'bot', labelKey: 'links.filterBots', icon: 'i-lucide-bot' },
  { key: 'agent', labelKey: 'links.filterAgents', icon: 'i-lucide-brain-circuit' }
]

const query = ref('')
const filter = ref<KindFilter>('all')
const staged = ref<StagedAttachment[]>([])
/** Seeded by an 'attach' plan so the rebuild bar opens with the AI's instruction. */
const rebuildInstruction = ref('')

const needle = computed(() => query.value.trim().toLowerCase())
const showWidgets = computed(() => filter.value === 'all' || filter.value === 'widget')

const widgetMatches = computed(() => {
  if (!showWidgets.value) return []
  const q = needle.value
  return q ? inventory.widgets.value.filter((w) => w.title.toLowerCase().includes(q)) : inventory.widgets.value
})

const sourceMatches = computed(() => {
  const q = needle.value
  return inventory.sources.value.filter((c) => {
    if (filter.value !== 'all' && c.kind !== filter.value) return false
    return !q || c.label.toLowerCase().includes(q)
  })
})

const hasAnything = computed(() => inventory.widgets.value.length > 0 || inventory.sources.value.length > 0)
const hasMatches = computed(() => widgetMatches.value.length > 0 || sourceMatches.value.length > 0)

/** Filtered to a kind you own none of, with an empty search box: "no matches" would
 *  blame the query, when the real answer is that there are no bots (or agents, or
 *  widgets) to wire to yet. Each kind says so in its own words, and points somewhere.
 *
 *  Gated on `inventoryReady` for the same reason the "Deleted" verdict above is: the
 *  bots and agents stores are loaded by this mount, so for the first frames after
 *  opening the tab EVERY kind looks empty and the tab confidently told you to go
 *  create a bot you already have. */
const EMPTY_KIND_KEY: Partial<Record<KindFilter, string>> = {
  widget: 'links.noWidgetsToLink',
  backend: 'links.noBackendsYet',
  bot: 'links.noBotsYet',
  agent: 'links.noAgentsYet'
}
const emptyKindKey = computed(() => {
  if (needle.value || filter.value === 'all') return null
  const kind = filter.value
  // Widgets come from the (synchronous) dashboards store, so their verdict is safe
  // immediately; bots and agents have to wait for load().
  if (kind !== 'widget' && !inventoryReady.value) return null
  const empty = kind === 'widget'
    ? inventory.widgets.value.length === 0
    : inventory.sources.value.every((c) => c.kind !== kind)
  return empty ? (EMPTY_KIND_KEY[kind] ?? null) : null
})

/** Filtered to bots or agents before their stores have answered: the honest verdict is
 *  "still looking", not "nothing matches that" (which blames a search box the user
 *  never touched) and certainly not "you have no bots". */
const loadingKind = computed(
  () => !inventoryReady.value && filter.value !== 'all' && filter.value !== 'widget'
)

/** How many of each kind the picker holds, shown on the chips. Without it, finding
 *  out whether you own any agents costs a click on a filter that may then tell you
 *  "none" — the counts answer that before you press anything. */
const kindCounts = computed<Record<KindFilter, number>>(() => {
  const counts = { all: 0, widget: inventory.widgets.value.length, connection: 0, bot: 0, agent: 0, backend: 0 }
  for (const s of inventory.sources.value) counts[s.kind]++
  counts.all = counts.widget + inventory.sources.value.length
  return counts
})

const myLinks = computed(() =>
  links.links.value.filter((l) => l.sourceWidgetId === props.widgetId || l.targetWidgetId === props.widgetId)
)

const KIND_ICON: Record<AttachmentKind, string> = {
  connection: 'i-lucide-plug',
  bot: 'i-lucide-bot',
  agent: 'i-lucide-brain-circuit',
  backend: 'i-lucide-server'
}

/** Singular, for a single row — the filter chips' plurals read wrong on one item. */
const KIND_LABEL_KEY: Record<AttachmentKind, string> = {
  connection: 'links.kindConnection',
  bot: 'links.kindBot',
  agent: 'links.kindAgent',
  backend: 'links.kindBackend'
}

interface AttachmentRow {
  row: WidgetAttachment
  label: string
  icon: string
  accent?: string
  /** Its bot/agent has been deleted since — the widget's rebuilt code now listens to
   *  something that will never emit, which is worth saying out loud. */
  missing: boolean
}

/** Attachment rows resolved against the LIVE inventory. The stored `label` is a
 *  snapshot taken at attach time (so a deleted target still renders something), which
 *  also means a renamed bot kept showing its old name here forever. */
const myAttachments = computed<AttachmentRow[]>(() =>
  attachmentsStore.attachments.value
    .filter((a) => a.widgetId === props.widgetId)
    .map((a) => {
      const card = inventory.sourceFor(a.kind, a.targetId)
      return {
        row: a,
        label: card?.label ?? a.label,
        icon: card?.icon ?? KIND_ICON[a.kind],
        accent: card?.accent,
        // Connections come from the static catalog, so one is never truly "gone" —
        // only an owned bot or agent can be deleted out from under an attachment.
        missing: inventoryReady.value && !card && a.kind !== 'connection'
      }
    })
)

/** Write the live names back onto the stored rows, so the snapshot self-heals rather
 *  than drifting further every time a bot is renamed. */
async function healLabels() {
  for (const entry of myAttachments.value) {
    if (!entry.missing && entry.label !== entry.row.label) {
      await attachmentsStore.refreshLabel(entry.row.id, entry.label)
    }
  }
}

function other(link: Link) {
  const id = link.sourceWidgetId === props.widgetId ? link.targetWidgetId : link.sourceWidgetId
  return { id, title: titleFor(id) ?? t('links.unknownWidget') }
}
function arrow(link: Link): string {
  if (link.bidirectional) return '↔'
  return link.sourceWidgetId === props.widgetId ? '→' : '←'
}

// What each wire last carried, live (see useWidgetBus's activity maps). The row says it
// in a few characters — the topic and how long ago — so "is this wire doing anything?"
// is answered by looking, without opening the editor and running a test.
const { wireActivity } = useWireActivity()
const { relativeTime } = useRelativeTime(() => t('links.activityNow'), { locale })
function activityOf(link: Link): WireActivity | undefined {
  return wireActivity.value.get(link.id)
}
function activityTitle(link: Link, a: WireActivity): string {
  const name = a.widgetId === props.widgetId ? props.widgetTitle : titleFor(a.widgetId) ?? t('links.unknownWidget')
  return t('links.lastCarried', { topic: a.topic, name, when: relativeTime(a.at) })
}

/**
 * Every data source of the SELECTED version: the venues the runtime resolved to,
 * merged with a static read of that version's source. Two things come out of the scan
 * that nothing else in this tab could see:
 *
 *  · venues named by a `provider:` literal that the runtime has not resolved yet —
 *    a widget the user has never let run, or one whose venue only comes up on a code
 *    path they have not hit, was wired to nothing as far as this tab was concerned.
 *  · PUBLIC APIS. `ctx.data.http()` needs no venue, no key and no connection row, so
 *    a widget whose entire job is reading `api.frankfurter.app` produced no usage, no
 *    attachment and no catalog entry — the tab said "nothing wired up yet" about a
 *    widget that is nothing BUT wiring.
 *
 * Scoped to the version on show, so moving the rail's reading head re-answers it.
 */
const { buildRows } = useWidgetConnectionRows()
const dataSources = computed(() => buildRows(props.widgetId, props.versionCode ?? ''))

/**
 * Venues this widget reads: what the runtime actually resolved (useWidgetConnections —
 * persisted on the widget head, so it survives a reload and reaches other devices),
 * plus what the selected version's code names outright.
 *
 * These are wiring in every sense that matters to the person looking at the tab: a
 * widget pulling Binance candles IS wired to Binance. It just was not declared through
 * the picker, so it has no WidgetAttachment row and the tab used to insist nothing was
 * wired while the header's connections popover listed the venue right above it.
 *
 * They stay READ-ONLY. An attachment is a declaration you can revoke; this is an
 * observation about what the code does, so a delete button would promise something it
 * cannot deliver — the next request would just record it again. Anything already
 * declared as an attachment is dropped here so it renders once, as the richer row.
 */
const usedConnections = computed(() => {
  const declared = new Set(
    myAttachments.value.filter((a) => a.row.kind === 'connection').map((a) => a.row.targetId)
  )
  return dataSources.value.venues
    .filter((v) => !declared.has(v.venueId))
    .map((v) => {
      const card = inventory.sourceFor('connection', v.venueId)
      return {
        venueId: v.venueId,
        label: card?.label ?? v.name,
        icon: card?.icon ?? KIND_ICON.connection,
        accent: card?.accent,
        logoUrl: card?.logoUrl,
        logoFit: card?.logoFit,
        detail: t('links.usedByCode')
      }
    })
})

/**
 * Public APIs the selected version reads through the keyless proxy — one row per host.
 *
 * Read-only for the same reason the venue rows are, and for one more: there is nothing
 * to revoke. No key, no account, no catalog entry — the wire IS the URL in the code, so
 * the only way to remove it is to change the code, which is what the builder is for.
 */
const usedApis = computed(() => dataSources.value.openApis)

/** What the pickers below grey out as "you already have this". Links are upserted on
 *  the widget PAIR and attachments on (kind, target), so a second pick reopens or
 *  refreshes the first rather than adding a duplicate — the badge is what makes that
 *  predictable instead of surprising. */
const linkedWidgetIds = computed(() => myLinks.value.map((l) => other(l).id))
const attachedKeys = computed(() => [
  ...myAttachments.value.map((a) => `${a.row.kind}:${a.row.targetId}`),
  // A venue the widget demonstrably calls — or whose id is written into the version on
  // show — is already wired, whether or not anyone ever declared it in the picker.
  ...usedConnections.value.map((u) => `connection:${u.venueId}`)
])

/** Deleting a Link throws away AI-generated code and its whole version history, and
 *  there is no recycle bin for links — so it asks first. An attachment is only a
 *  declaration (the rebuilt widget code it describes stays put), so removing one is
 *  cheap and stays a single click. */
const pendingDelete = ref<Link | null>(null)

async function confirmDeleteLink() {
  const id = pendingDelete.value?.id
  pendingDelete.value = null
  if (id) await links.remove(id)
}
async function removeAttachment(id: string) {
  await attachmentsStore.remove(id)
}

// --- Widget picker -> hand off to the existing create-or-open flow in LinksTab.vue.
async function onPickWidget(targetId: string) {
  const link = await links.create({ sourceWidgetId: props.widgetId, targetWidgetId: targetId })
  emit('edit', link.id)
}

// --- Source picker -> stage/unstage (the actual rebuild lives in LinksRebuildBar).
function onToggleSource(payload: StagedAttachment) {
  const i = staged.value.findIndex((s) => s.kind === payload.kind && s.targetId === payload.targetId)
  if (i >= 0) staged.value = staged.value.filter((_, idx) => idx !== i)
  else staged.value = [...staged.value, payload]
}
function onRemoveStaged(index: number) {
  staged.value = staged.value.filter((_, i) => i !== index)
}
function onRebuilt() {
  picked.value = 'wiring'
  staged.value = []
  rebuildInstruction.value = ''
}

// --- Natural language. A resolved plan is applied, not just displayed: a 'link'
// plan creates the link and asks the host to generate its code immediately (the
// editor shows the stream and owns the Stop button), while an 'attach' plan stages
// its sources with the instruction pre-filled — that one still costs a widget
// rebuild, so it waits for a deliberate click.
async function onPlannedLink(plan: LinkPlanLink) {
  const link = await links.create({
    sourceWidgetId: props.widgetId,
    targetWidgetId: plan.targetWidgetId,
    bidirectional: plan.bidirectional,
    title: plan.title || t('links.nl.newWire')
  })
  picked.value = 'wiring'
  emit('autoGenerate', link.id, plan.instruction)
}

function onPlannedAttach(plan: LinkPlanAttach) {
  const resolved = plan.sources
    .map((s) => inventory.sourceFor(s.kind, s.id))
    .filter((card): card is NonNullable<typeof card> => !!card)
    .map((card) => ({ kind: card.kind, targetId: card.id, label: card.label }))
  if (!resolved.length) return
  staged.value = resolved
  rebuildInstruction.value = plan.instruction
  // Reveal what was picked: an "all" list scrolled elsewhere would hide the change.
  filter.value = resolved[0]!.kind
  query.value = ''
  // The picked sources and the rebuild bar they feed live with the picker.
  picked.value = 'browse'
}

// --- The live map: enabled links + attachments + venues in use, as graph nodes.
// Used connections have no enabled flag — the widget's code calls them, so they are
// always live. Each node carries the real mark (venue logo, widget thumbnail) so
// the picture is of THIS wiring, not a generic plug-and-cube.
const radialNodes = computed<LinksRadialNode[]>(() => [
  ...myLinks.value.filter((l) => l.enabled).map((l) => {
    const peer = other(l)
    return {
      id: l.id,
      kind: 'widget' as const,
      label: peer.title,
      widgetId: peer.id,
      imageUrl: pictureFor(peer.id),
      detail: arrow(l)
    }
  }),
  ...myAttachments.value
    .filter((a) => a.row.enabled)
    .map((a) => {
      const card = inventory.sourceFor(a.row.kind, a.row.targetId)
      return {
        id: a.row.id,
        kind: a.row.kind,
        label: a.label,
        accent: a.accent,
        icon: a.icon,
        logoUrl: card?.logoUrl,
        logoFit: card?.logoFit,
        detail: t(KIND_LABEL_KEY[a.row.kind])
      }
    }),
  ...usedConnections.value.map((u) => ({
    id: `used:${u.venueId}`,
    kind: 'connection' as const,
    label: u.label,
    accent: u.accent,
    logoUrl: u.logoUrl,
    logoFit: u.logoFit,
    detail: u.detail
  })),
  // A public endpoint is drawn like any other source: the map answers "what feeds this
  // widget", and leaving the keyless half out made a widget built entirely on open data
  // look unfed.
  ...usedApis.value.map((a) => ({
    id: `api:${a.host}`,
    kind: 'connection' as const,
    label: a.host,
    icon: 'i-lucide-globe',
    detail: t('links.kindPublicApi')
  }))
])

/** Hub spokes for every live node, plus chords between two neighbours that are
 *  also wired to each other — that is what makes a triangle of widgets look like
 *  a triangle instead of three anonymous spokes. */
const radialEdges = computed<LinksRadialEdge[]>(() => {
  const spokes: LinksRadialEdge[] = radialNodes.value.map((n) => ({
    from: WIRING_CENTER_ID,
    to: n.id,
    bidirectional: n.kind === 'widget'
      ? myLinks.value.find((l) => l.id === n.id)?.bidirectional
      : undefined
  }))
  const neighborByWidget = new Map<string, string>()
  for (const l of myLinks.value) {
    if (!l.enabled) continue
    neighborByWidget.set(other(l).id, l.id)
  }
  const chords: LinksRadialEdge[] = []
  for (const l of links.links.value) {
    if (!l.enabled) continue
    const a = neighborByWidget.get(l.sourceWidgetId)
    const b = neighborByWidget.get(l.targetWidgetId)
    if (!a || !b || a === b) continue
    chords.push({ from: a, to: b, bidirectional: l.bidirectional })
  }
  return [...spokes, ...chords]
})

const centerImage = computed(() => pictureFor(props.widgetId))

const wiringCount = computed(() =>
  myLinks.value.length + myAttachments.value.length + usedConnections.value.length + usedApis.value.length
)
const hasWiring = computed(() => wiringCount.value > 0)

/** The caption counts EVERY row; the map above it draws only the live ones. Without
 *  this, switching a link off left "Wired to 3 things" over a picture of two, which
 *  reads as a bug rather than as the pause the user just asked for. */
const pausedCount = computed(() =>
  myLinks.value.filter((l) => !l.enabled).length + myAttachments.value.filter((a) => !a.row.enabled).length
)

/** A Link with no version has no code, so it routes nothing — it is a placeholder a
 *  canvas gesture or a failed generation left behind. It looked identical to a working
 *  link in this list (same title, same arrow, switch on), so the only way to find out
 *  it did nothing was to wonder why the wiring never fired. */
function needsSetup(link: Link): boolean {
  return link.versions.length === 0
}
</script>

<template>
  <!-- One scroll surface for the whole tab. Splitting it into a fixed header plus a
       flex-1 picker looks tidier but collapses in a real inspector: the radial art,
       composer, blurb, search and chips are all fixed-height, so on a ~700px panel the
       picker was the only thing that could shrink — and it shrank to nothing. Scrolling
       the lot instead, with the search and filters pinned, keeps the picker reachable at
       any panel height. -->
  <!-- min-w-0: as a flex item this column defaults to min-width:auto, so the widest
       nowrap thing inside it (the composer's ⌘/CTRL + ↵ hint) set a floor the column
       refused to shrink below — the tab rendered ~45px wider than the panel and the
       right edge of everything in it was simply clipped. -->
  <div class="flex min-h-0 min-w-0 flex-1 flex-col">
    <!-- Outside the scroller on purpose: the panes scroll under it, and the picker's own
         sticky search row then has nothing to collide with. -->
    <div class="mb-1.5 flex shrink-0 items-center gap-1">
      <div class="filter-rail min-w-0 flex-1" role="tablist" :aria-label="t('links.panes')">
        <button
          v-for="p in PANES"
          :key="p.key"
          type="button"
          role="tab"
          class="filter-chip flex-1 justify-center"
          :class="{ 'filter-chip-on': pane === p.key }"
          :aria-selected="pane === p.key"
          :data-testid="`wires-pane-${p.key}`"
          @click="picked = p.key"
        >
          <UIcon :name="p.icon" class="size-3 shrink-0" />
          {{ t(p.labelKey) }}
          <span v-if="p.key === 'wiring' && wiringCount" class="filter-chip-count">{{ wiringCount }}</span>
        </button>
      </div>
      <UButton
        size="xs"
        color="neutral"
        variant="ghost"
        square
        :icon="introOpen ? 'i-lucide-x' : 'i-lucide-circle-help'"
        :aria-label="introOpen ? t('links.hideIntro') : t('links.showIntro')"
        @click="introOpen = !introOpen"
      />
    </div>

    <div ref="scrollerEl" class="min-h-0 flex-1 overflow-y-auto pr-0.5">
      <!-- What Wires are, at the top where an explanation is actually read. It is
           dismissible because it is onboarding, not chrome: once you know, it is
           ~170px of fold standing between you and the composer. Closing it swaps
           the X for a "?" on the same spot, so it is one click back. -->
      <div
        v-if="introOpen"
        class="links-empty relative mb-2 flex flex-col items-center gap-2 px-1 text-center"
        role="status"
      >
        <LinksEmptyArt v-if="roomy" />
        <div class="flex max-w-[15rem] flex-col items-center gap-1">
          <p class="text-[13px] font-semibold tracking-tight text-highlighted">
            {{ t('links.emptyTitle') }}
          </p>
          <p class="text-[11px] leading-snug text-muted">
            {{ t('links.emptyBody') }}
          </p>
        </div>
      </div>
      <!-- My wiring — first after the intro, because managing what exists beats
           browsing what doesn't (and beats the radial/composer greeting). With
           nothing wired there is no heading at all: it would label an empty list,
           and the count line below already says "nothing wired yet". -->
      <div v-show="pane === 'wiring'">
      <p v-if="!hasWiring" class="px-1 py-6 text-center text-[11px] leading-snug text-dimmed">
        {{ t('links.nothingWiredYet') }}
      </p>
      <section v-if="hasWiring" class="mt-1">
        <p class="mb-1.5 flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('links.myWiring') }}
          <span class="rounded-full bg-elevated px-1.5 py-px text-[9.5px] font-medium normal-case tracking-normal">
            {{ wiringCount }}
          </span>
        </p>
        <div class="flex flex-col gap-1">
          <div
            v-for="l in myLinks"
            :key="l.id"
            :data-link-id="l.id"
            class="wiring-row flex items-center gap-1.5 rounded-md border px-2 py-1.5"
            :class="[
              l.enabled ? '' : 'opacity-60',
              needsSetup(l) ? 'border-warning/40' : 'border-default',
              l.id === highlightId ? 'wiring-row--new' : ''
            ]"
          >
            <!-- A container, so the activity chip can drop its topic (keeping the
                 time) when the row is narrow rather than squeeze the wire's name. -->
            <button
              class="@container flex min-w-0 flex-1 items-center gap-1.5 text-left"
              :aria-label="t('links.openLink', { title: l.title })"
              @click="emit('edit', l.id)"
            >
              <UIcon name="i-lucide-link" class="size-3.5 shrink-0 text-dimmed" />
              <!-- The wire's own name holds its ground (up to a cap); the partner and
                   the activity chip give way first when the panel is narrow. -->
              <span class="max-w-[45%] shrink-0 truncate text-xs text-highlighted">{{ l.title }}</span>
              <!-- Truncates rather than shrink-0: a widget called "BTC/USD 4h with
                   volume profile" pushed the row wider than the panel, and the switch
                   and the delete button went off the right edge with it. -->
              <span class="truncate text-[11px] text-dimmed">{{ arrow(l) }} {{ other(l).title }}</span>
              <span v-if="needsSetup(l)" class="wiring-flag shrink-0">{{ t('links.needsSetup') }}</span>
              <!-- Keyed on the delivery time: each new one re-creates the chip, so its
                   one-shot flash plays again. -->
              <span
                v-else-if="activityOf(l)"
                :key="activityOf(l)!.at"
                class="wire-activity ml-auto flex shrink-0 items-center gap-0.5"
                :title="activityTitle(l, activityOf(l)!)"
              >
                <UIcon name="i-lucide-activity" class="size-3 shrink-0" />
                <span class="hidden max-w-[5.5rem] truncate @[15rem]:inline">{{ activityOf(l)!.topic }} ·</span>
                <span class="tabular-nums">{{ relativeTime(activityOf(l)!.at) }}</span>
              </span>
            </button>
            <USwitch
              :model-value="l.enabled"
              size="xs"
              :aria-label="l.enabled ? t('links.disableLink') : t('links.enableLink')"
              @update:model-value="links.toggle(l.id, $event)"
            />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('links.deleteLink')"
              @click="pendingDelete = l"
            />
          </div>

          <div
            v-for="a in myAttachments"
            :key="a.row.id"
            class="wiring-row flex items-center gap-1.5 rounded-md border px-2 py-1.5"
            :class="[a.row.enabled ? '' : 'opacity-60', a.missing ? 'border-warning/40' : 'border-default']"
          >
            <span class="flex min-w-0 flex-1 items-center gap-1.5">
              <UIcon
                :name="a.icon"
                class="size-3.5 shrink-0"
                :class="a.missing ? 'text-warning' : 'text-dimmed'"
                :style="a.accent && !a.missing ? { color: a.accent } : undefined"
              />
              <span class="truncate text-xs text-highlighted">{{ a.label }}</span>
              <!-- Which of the three source kinds this is. A link row says where it
                   points; an attachment row said only a bare name, so a bot and a
                   connection called the same thing were indistinguishable. -->
              <span class="shrink-0 text-[11px] text-dimmed">{{ t(KIND_LABEL_KEY[a.row.kind]) }}</span>
              <span v-if="a.missing" class="wiring-flag shrink-0">
                {{ t('links.attachmentMissing') }}
              </span>
            </span>
            <USwitch
              :model-value="a.row.enabled"
              size="xs"
              :aria-label="a.row.enabled ? t('links.disableAttachment') : t('links.enableAttachment')"
              @update:model-value="attachmentsStore.setEnabled(a.row.id, $event)"
            />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('links.removeAttachment')"
              @click="removeAttachment(a.row.id)"
            />
          </div>

          <!-- Venues the widget's own code calls. Read-only on purpose: there is no
               switch or delete because this is an observation, not a declaration —
               the next request would record it straight back. -->
          <div
            v-for="u in usedConnections"
            :key="`used:${u.venueId}`"
            class="wiring-row flex items-center gap-1.5 rounded-md border border-default border-dashed px-2 py-1.5"
          >
            <span class="flex min-w-0 flex-1 items-center gap-1.5">
              <UIcon
                :name="u.icon"
                class="size-3.5 shrink-0 text-dimmed"
                :style="u.accent ? { color: u.accent } : undefined"
              />
              <span class="truncate text-xs text-highlighted">{{ u.label }}</span>
              <span class="shrink-0 text-[11px] text-dimmed">{{ t(KIND_LABEL_KEY.connection) }}</span>
            </span>
            <span class="shrink-0 text-[10px] uppercase tracking-wide text-dimmed">
              {{ t('links.usedByCode') }}
            </span>
          </div>

          <!-- Public APIs this version reads through ctx.data.http(). No key, no
               account, no catalog entry — so there is nothing to switch off and
               nothing to connect: the wire is the URL in the code. The host is the
               name, because it is the only name these have. -->
          <div
            v-for="a in usedApis"
            :key="`api:${a.host}`"
            class="wiring-row flex items-center gap-1.5 rounded-md border border-default border-dashed px-2 py-1.5"
            :title="a.url"
          >
            <span class="flex min-w-0 flex-1 items-center gap-1.5">
              <UIcon name="i-lucide-globe" class="size-3.5 shrink-0 text-dimmed" />
              <span class="truncate text-xs text-highlighted">{{ a.host }}</span>
              <span class="shrink-0 text-[11px] text-dimmed">{{ t('links.kindPublicApi') }}</span>
            </span>
            <span class="shrink-0 text-[10px] uppercase tracking-wide text-dimmed">
              {{ t('links.usedByCode') }}
            </span>
          </div>
        </div>
      </section>

      <!-- Only once there IS something to draw. With nothing wired the radial fell back
           to three faint placeholder nodes — a ~180px picture of wiring that does not
           exist, sitting directly above a card that explains the same idea in words and
           art. In a normally-sized widget box that cost the whole fold: opening Wires
           showed a diagram and a text box, and the wiring list and the picker both
           started below the visible area. -->
      <LinksRadialArt
        v-if="hasWiring && roomy"
        :nodes="radialNodes"
        :edges="radialEdges"
        :center-image="centerImage"
        :center-label="widgetTitle"
        class="mb-1 mt-3"
      />
      <p
        class="text-center text-[11px] font-medium text-muted"
        :class="hasWiring && roomy ? '' : 'mt-2'"
      >
        {{ hasWiring ? t('links.wiredCount', { count: wiringCount }) : t('links.nothingWiredYet') }}
        <span v-if="pausedCount" class="text-dimmed">· {{ t('links.pausedCount', { count: pausedCount }) }}</span>
      </p>

      </div>

      <div v-show="pane === 'describe'">
      <LinksNlComposer
        class="mt-1"
        :widget-id="widgetId"
        :widget-title="widgetTitle"
        @link="onPlannedLink"
        @attach="onPlannedAttach"
      />
      </div>

      <!-- The picker — the full inventory, one search box, one kind filter.
           Sticky chrome owns the section's top border and padding so the list
           can't slide through above it on scroll. -->
      <section v-show="pane === 'browse'">
        <div class="sticky top-0 z-10 bg-elevated/70 pb-2 backdrop-blur-sm">
          <p class="mb-2 flex items-center gap-1.5 px-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('links.addWiring') }}
            <span class="rounded-full bg-elevated px-1.5 py-px text-[9.5px] font-medium normal-case tracking-normal text-muted">
              {{ kindCounts.all }}
            </span>
          </p>

          <UInput
            v-model="query"
            size="xs"
            type="search"
            icon="i-lucide-search"
            class="w-full"
            :aria-label="t('links.searchEverything')"
            :placeholder="t('links.searchEverything')"
          />

          <!-- One segmented rail, not five loose pills: selected state reads as a
               raised tab rather than a magenta wash, and the counts still answer
               "do I even have any agents?" without a click each. -->
          <div
            class="filter-rail mt-2"
            role="group"
            :aria-label="t('links.filterByKind')"
          >
            <button
              v-for="f in FILTERS"
              :key="f.key"
              type="button"
              class="filter-chip"
              :class="{ 'filter-chip-on': filter === f.key }"
              :aria-pressed="filter === f.key"
              @click="filter = f.key"
            >
              <UIcon :name="f.icon" class="size-3 shrink-0" />
              {{ t(f.labelKey) }}
              <span class="filter-chip-count">{{ kindCounts[f.key] }}</span>
            </button>
          </div>
        </div>

        <!-- Only on "All": narrowed filters already say what they are, and the
             empty-kind copy covers "you have none of these". -->
        <p
          v-if="filter === 'all'"
          class="px-0.5 pb-2 pt-2 text-[11px] leading-snug text-muted"
        >
          {{ t('links.explainAll') }}
        </p>

        <p v-if="!hasAnything" class="px-1 py-4 text-center text-[11px] leading-snug text-dimmed">
          {{ t('links.nothingToWire') }}
        </p>
        <p v-else-if="emptyKindKey" class="px-1 py-4 text-center text-[11px] leading-snug text-dimmed">
          {{ t(emptyKindKey) }}
        </p>
        <p
          v-else-if="!hasMatches && loadingKind"
          class="flex items-center justify-center gap-1.5 px-1 py-4 text-[11px] text-dimmed"
          role="status"
        >
          <UIcon name="i-lucide-loader-circle" class="size-3 animate-spin" />
          {{ t('links.loadingSources') }}
        </p>
        <p v-else-if="!hasMatches" class="px-1 py-3 text-center text-[11px] text-dimmed">
          {{ t('links.noMatches') }}
        </p>
        <div v-else class="flex flex-col gap-2">
          <LinksWidgetPicker
            v-if="widgetMatches.length"
            :entries="widgetMatches"
            :linked-ids="linkedWidgetIds"
            @pick="onPickWidget"
          />
          <LinksSourcePicker
            v-if="sourceMatches.length"
            :cards="sourceMatches"
            :staged="staged"
            :attached-keys="attachedKeys"
            @toggle="onToggleSource"
          />
        </div>
      </section>
    </div>

    <!-- Stays pinned below the scroller: it's the confirm step for what you just
         staged, and it can't be the one thing that scrolls out of reach. -->
    <LinksRebuildBar
      v-if="staged.length"
      class="mt-2 shrink-0"
      :widget-id="widgetId"
      :staged="staged"
      :instruction="rebuildInstruction"
      @remove="onRemoveStaged"
      @rebuilt="onRebuilt"
    />

    <UiConfirmModal
      :open="!!pendingDelete"
      :title="t('links.deleteLinkTitle')"
      :description="pendingDelete ? t('links.deleteLinkDesc', { title: pendingDelete.title }) : ''"
      :confirm-label="t('links.deleteLink')"
      @update:open="(v: boolean) => { if (!v) pendingDelete = null }"
      @confirm="confirmDeleteLink"
    />
  </div>
</template>

<style scoped>
.filter-rail {
  display: flex;
  flex-wrap: wrap;
  gap: 2px;
  padding: 2px;
  border-radius: 0.5rem;
  background: var(--ui-bg-elevated);
  border: 1px solid var(--ui-border);
}
.filter-chip {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  border-radius: 0.375rem;
  padding: 0.28rem 0.55rem;
  font-size: 11px;
  font-weight: 500;
  line-height: 1.2;
  color: var(--ui-text-muted);
  background: transparent;
  transition: background 0.12s, color 0.12s, box-shadow 0.12s;
}
.filter-chip:hover {
  color: var(--ui-text-highlighted);
  background: color-mix(in oklch, var(--ui-bg) 55%, transparent);
}
.filter-chip-on {
  color: var(--ui-text-highlighted);
  background: var(--ui-bg);
  box-shadow:
    0 0 0 1px color-mix(in oklch, var(--ui-border) 80%, transparent),
    0 1px 2px rgb(0 0 0 / 0.12);
}
.filter-chip-count {
  font-variant-numeric: tabular-nums;
  font-size: 10px;
  font-weight: 500;
  color: var(--ui-text-dimmed);
}
.filter-chip-on .filter-chip-count {
  color: var(--ui-text-muted);
}

.wiring-row {
  transition: background 0.12s, border-color 0.12s;
}
.wiring-row:hover {
  background: color-mix(in oklch, var(--ui-bg-elevated) 60%, transparent);
}

/* The row you just made, on the way back from the editor. One pass — a permanent
   marker would still be shouting at you three visits later. */
.wiring-row--new {
  border-color: color-mix(in oklch, var(--ui-primary) 50%, var(--ui-border));
  animation: wiring-row-in 1.6s ease-out both;
}
@keyframes wiring-row-in {
  0% { background: color-mix(in oklch, var(--ui-primary) 22%, transparent); }
  100% { background: transparent; }
}

@media (prefers-reduced-motion: reduce) {
  .wiring-row--new {
    animation: none;
  }
}

/* "Deleted" / "Needs setup": the same amber flag for the same meaning — this row is
   listed but is not doing anything. */
.wire-activity {
  border-radius: 9999px;
  padding: 0 0.3rem;
  font-size: 10px;
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  animation: wire-activity-flash 0.9s ease-out;
}

@keyframes wire-activity-flash {
  0% { background: color-mix(in oklch, var(--ui-primary) 35%, transparent); }
  100% { background: color-mix(in oklch, var(--ui-primary) 10%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .wire-activity { animation: none; }
}

.wiring-flag {
  border-radius: 9999px;
  padding: 0 0.3rem;
  font-size: 10px;
  font-weight: 500;
  color: var(--ui-warning);
  background: color-mix(in oklch, var(--ui-warning) 14%, transparent);
}

.links-empty {
  animation: links-empty-in 0.45s cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes links-empty-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.98);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}

@media (prefers-reduced-motion: reduce) {
  .links-empty {
    animation: none;
  }
}
</style>
