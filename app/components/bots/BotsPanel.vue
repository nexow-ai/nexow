<script setup lang="ts">
// The Bots side panel — a top-level panel (after Library) that graduated from an
// Account tab. Signed out: the same sign-in pitch as Account → Profile. Signed in,
// two sub-views:
//   - Inbox:  received alerts (notify-delivery signals) — the "where do I get it".
//   - Build:  a VISUAL workflow — the bot processor centered, its data source and
//     heartbeat feeding in, its delivery output(s) on the right (BotHub), with a
//     config drawer per node. AI "describe it" still works — it fills the graph.
//     Below the builder, the list of saved bots (run / enable / edit / delete).
// A bot's DELIVERY decides where its signals go: notify → this inbox, bus →
// widgets. Condition processors default to notify; digests to bus.
import { generateBot } from '~/composables/codegen/useBotAI'
import { InsufficientCreditsError } from '~/codegen/credits'
import { defaultDeliveriesFor, normalizeDeliveries, validateSpec, type BotSpec, type Delivery } from '~/bots/contract'
import { isCloudAccountProvider } from '~/bots/accountProviders'
import { isCloudDbProvider } from '~/bots/dbProviders'
import type { RunResult, BotRow } from '~/composables/bots/useBots'
import { listConnections } from '~/connections/connectionDb'
import type { Connection } from '~/connections/connectionTypes'
import {
  emptyBuilder,
  withProcessor,
  builderToSpec,
  deliveryConfigError,
  rowToBuilder,
  sourceSummary,
  toggleDelivery,
  type BotBuilder,
  type BotNodeId
} from '~/bots/builder'
import type { ProcessorKind } from '~/bots/contract'
import type { CreationPhase } from '~/bots/creationSequence'
import type { BotStarter } from '~/bots/starters'
import { buildBotMonitor } from '~/bots/monitorWidgets'
import BotsMissionControl from './mission-control/BotsMissionControl.vue'
import BotsFleetMonitor from './mission-control/BotsFleetMonitor.vue'
import BotsWelcomeShowcase from './BotsWelcomeShowcase.vue'
import BotAiComposer from './BotAiComposer.vue'
import BotStarterRecipes from './BotStarterRecipes.vue'
import BotHub from './BotHub.vue'
import BotBuilderStage from './BotBuilderStage.vue'

const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })
const { botsOpen } = useBotsPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('bots')
const store = useBots()
const { bots, loaded } = store
const inbox = useBotInbox()
const cloud = useBotConnections()
const dashboards = useDashboards()
const toast = useToast()
const { mcOpen } = useBotsMissionControl()
const { dismissed: welcomeDismissed, dismiss: dismissWelcome } = useBotsWelcome()

// First-run pitch: empty fleet + intro not skipped yet. Creating a bot hides it
// naturally; Skip / CTAs persist the dismiss so power users keep the panel chrome.
const showWelcome = computed(() => loaded.value && bots.value.length === 0 && !welcomeDismissed.value)

// Decorative bot graph for the empty-inbox welcome hero (both outputs lit so the
// little pipeline reads full + alive) — the Bots analog of the Agents preview radial.
const demoBuilder = { ...emptyBuilder(), delivery: ['notify', 'bus'] as Delivery[] }

// Local connections eligible to be enabled for cloud: Tier-2 broker venues (a bot
// READS a real account) and database venues (a bot WRITES its signals to a table).
const localConns = ref<Connection[]>([])
const cloudEligible = (venueId: string) => isCloudAccountProvider(venueId) || isCloudDbProvider(venueId)

const view = ref<'inbox' | 'build'>('inbox')
// Snapshot the read watermark when the inbox opens, so items that were unread stay
// highlighted for this viewing even though we immediately clear the unread badge.
const seenSnapshot = ref(0)

function refresh() {
  if (!auth.isAuthenticated.value) return
  void store.load()
  void inbox.load()
  void cloud.load()
  void listConnections().then((c) => { localConns.value = c.filter((x) => cloudEligible(x.venueId)) })
}
onMounted(refresh)
watch(auth.isAuthenticated, (v) => { if (v) refresh() })
// Refresh persisted state each time the panel is opened (mirrors LibraryPanel).
watch(botsOpen, (v) => { if (v) refresh() })
// Capture the read watermark when the inbox is shown (for per-item highlighting),
// and only advance it (mark seen) when the user leaves the inbox or the tab unmounts
// — otherwise the unread badge would clear before they've actually looked.
watch(view, (v, prev) => {
  if (v === 'inbox') seenSnapshot.value = inbox.lastSeen.value
  else if (prev === 'inbox') inbox.markSeen()
}, { immediate: true })
onUnmounted(() => { if (view.value === 'inbox') inbox.markSeen() })

const viewItems = computed(() => [
  { value: 'inbox', label: t('bots.tabInbox'), icon: 'i-lucide-inbox' },
  { value: 'build', label: t('bots.tabBuild'), icon: 'i-lucide-workflow' }
])

// --- visual builder ---
const prompt = ref('')
const generating = ref(false)
const genError = ref('')
const saveError = ref('')
const saving = ref(false)

// The working draft the hub + drawer edit. `id` is null for a new bot, set when
// editing an existing one.
const builder = reactive<BotBuilder>(emptyBuilder())
const selectedNode = ref<BotNodeId | null>(null)
const editing = computed(() => builder.id !== null)
// Nodes the user has opened in the config drawer — drives the sequence diagram.
const visitedNodes = ref<BotNodeId[]>([])
const creationPhase = ref<CreationPhase>('idle')
const aiPhase = ref<'thinking' | 'writing' | null>(null)
// The bot that was just created: highlights its card for a beat and scrolls it into
// view. The saved list sits at the BOTTOM of a long panel, so without this a
// successful create happens entirely off-screen.
const justCreatedId = ref<string | null>(null)
// Guards the post-save draft reset against a second save landing in its window.
let saveToken = 0
// The full-canvas overlay: same shared draft, just more room to wire it up.
const expanded = ref(false)

// Empty Build: AI + starter recipes own the viewport. The sequence diagram stays
// hidden until the user picks a recipe, generates, or opens the manual builder.
const manualBuild = ref(false)
const aiComposer = ref<{ focus: () => void } | null>(null)
const activeStarterId = ref<string | null>(null)
// Recipes and codegen pick a bot's SOURCE, so they only ever see broker
// connections — a database is a destination, never something to read candles from.
const accountCloudConns = computed(() => cloud.connections.value.filter((c) => !isCloudDbProvider(c.providerId)))
const starterConnections = computed(() =>
  accountCloudConns.value.map((c) => ({ id: c.id, providerId: c.providerId, accountId: c.accountId }))
)
const buildHero = computed(() =>
  loaded.value
  && bots.value.length === 0
  && !editing.value
  && !manualBuild.value
  && !generating.value
  && creationPhase.value === 'idle'
  && visitedNodes.value.length === 0
  && !activeStarterId.value
)

function loadBuilder(b: BotBuilder) {
  Object.assign(builder, b)
}
function newBot() {
  loadBuilder(emptyBuilder())
  selectedNode.value = null
  saveError.value = ''
  visitedNodes.value = []
  creationPhase.value = 'idle'
  aiPhase.value = null
  manualBuild.value = false
  activeStarterId.value = null
}
function editBot(c: BotRow) {
  loadBuilder(rowToBuilder(c))
  selectedNode.value = 'processor'
  saveError.value = ''
  visitedNodes.value = ['source', 'trigger', 'processor', 'out-notify', 'out-bus', 'out-db']
  creationPhase.value = 'configuring'
  activeStarterId.value = null
  manualBuild.value = true
  view.value = 'build'
}
// From the fleet monitor's empty state / welcome CTA: jump into Build (recipes, not an empty modal).
function startFirstBot() {
  dismissWelcome()
  newBot()
  expanded.value = false
  view.value = 'build'
  nextTick(() => {
    document.querySelector<HTMLElement>('[data-bots-starters]')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  })
}
// Welcome "Describe with AI": open Build focused on the AI prompt shortcut.
function startWithAi() {
  dismissWelcome()
  newBot()
  expanded.value = false
  view.value = 'build'
  nextTick(() => aiComposer.value?.focus())
}

/** Apply a no-AI starter recipe into the working draft and reveal the workflow. */
function applyStarter(next: BotBuilder, starter: BotStarter) {
  loadBuilder(next)
  activeStarterId.value = starter.id
  // A recipe pre-wires the inbox/widget outputs; the database output isn't part of
  // any recipe (it needs a table only the user can name), so it stays unvisited.
  visitedNodes.value = ['source', 'trigger', 'processor', 'out-notify', 'out-bus']
  selectedNode.value = 'processor'
  creationPhase.value = 'configuring'
  manualBuild.value = true
  genError.value = ''
  saveError.value = ''
}

// --- hub / drawer interactions ---
function onSelectNode(id: BotNodeId) {
  // Clicking a node opens its config drawer; outputs are wired/unwired from there
  // (a bot can fan to several at once, so a single click can't mean both).
  selectedNode.value = selectedNode.value === id ? null : id
  if (!visitedNodes.value.includes(id)) visitedNodes.value = [...visitedNodes.value, id]
  if (creationPhase.value === 'idle') creationPhase.value = 'configuring'
}
function onPatch(patch: Partial<BotBuilder>) {
  Object.assign(builder, patch)
}
function onPickProcessor(kind: ProcessorKind) {
  Object.assign(builder, withProcessor(builder, kind))
}
function onToggleDelivery(d: Delivery) {
  builder.delivery = toggleDelivery(builder.delivery, d)
}

async function generate(fromVanish?: string) {
  // Vanish submit may clear v-model after emit; prefer the captured text when present.
  const p = (typeof fromVanish === 'string' ? fromVanish : prompt.value).trim()
  if (!p || generating.value) return
  generating.value = true
  genError.value = ''
  creationPhase.value = 'generating'
  aiPhase.value = 'thinking'
  try {
    const res = await generateBot(p, {
      connections: accountCloudConns.value.map((c) => ({ id: c.id, provider: c.providerId, accountId: c.accountId })),
      onPhase: (phase) => { aiPhase.value = phase },
      onText: () => { aiPhase.value = 'writing' }
    })
    creationPhase.value = 'validating'
    if (!res.spec) {
      genError.value = res.error ?? 'Generation failed'
      creationPhase.value = 'error'
      prompt.value = p
      return
    }
    const spec = res.spec
    loadBuilder({
      id: null,
      title: p.length <= 48 ? p : `${spec.processor} · ${spec.source.symbol ?? spec.source.provider}`,
      processor: spec.processor,
      source: spec.source,
      params: spec.params ?? {},
      topic: spec.signal?.topic ?? 'alert',
      schedule: '15m',
      delivery: defaultDeliveriesFor(spec.processor),
      // Codegen picks the processor + source; a database destination needs a
      // connection and table only the user can name, so it starts unwired.
      dbSink: null
    })
    visitedNodes.value = ['source', 'trigger', 'processor', 'out-notify']
    selectedNode.value = 'processor'
    activeStarterId.value = null
    manualBuild.value = true
    prompt.value = ''
    creationPhase.value = 'done'
    setTimeout(() => { if (creationPhase.value === 'done') creationPhase.value = 'configuring' }, 1200)
  } catch (e) {
    // Platform mode out of credits: point to the top-up / upgrade path like the other
    // AI surfaces, instead of surfacing the raw "insufficient_credits" string.
    if (e instanceof InsufficientCreditsError) genError.value = t('bots.needCredits')
    else genError.value = e instanceof Error ? e.message : 'Generation failed'
    creationPhase.value = 'error'
    prompt.value = p
  } finally {
    generating.value = false
    aiPhase.value = null
  }
}

async function saveBot() {
  if (saving.value) return
  const check = validateSpec(builderToSpec(builder))
  if (!check.ok) { saveError.value = check.error; return }
  // validateSpec covers the processor spec; delivery config (the db sink) sits
  // outside it, and the bots table has a matching constraint — so catch it here
  // with a message instead of letting Postgres reject the insert.
  const deliveryErr = deliveryConfigError(builder)
  if (deliveryErr) { saveError.value = t('bots.' + deliveryErr); return }
  saving.value = true
  saveError.value = ''
  creationPhase.value = 'saving'
  const payload = {
    title: builder.title || 'Untitled bot',
    spec: check.spec,
    schedule: builder.schedule,
    delivery: builder.delivery,
    dbSink: builder.dbSink ? { ...builder.dbSink } : null
  }
  const wasEditing = builder.id !== null
  // Held outside the try so a hiccup while CONFIRMING a save can't be mistaken for
  // the save itself failing.
  let saved: BotRow | null = null
  try {
    saved = wasEditing ? await store.update(builder.id!, payload) : await store.create(payload)
    creationPhase.value = 'done'
    // Hold the finished workflow (and its "Bot deployed" step) on screen before
    // handing back a blank draft. Resetting in the same tick wiped the 'done' phase
    // before it ever rendered, so a successful create looked like nothing happened.
    const token = ++saveToken
    setTimeout(() => {
      if (saveToken === token && creationPhase.value === 'done') newBot()
    }, 1600)
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Could not save'
    saveError.value = msg
    creationPhase.value = 'error'
    // The inline error renders next to the Create button, at the far bottom of the
    // panel's scroll — a toast makes a rejected save impossible to miss (a schema
    // that was missing a column used to read as "nothing happened").
    toast.add({
      title: t(wasEditing ? 'bots.saveFailed' : 'bots.createFailed'),
      description: msg,
      icon: 'i-lucide-triangle-alert',
      color: 'error'
    })
  } finally {
    saving.value = false
  }
  if (!saved) return
  if (wasEditing) toast.add({ title: t('bots.savedToast'), icon: 'i-lucide-check', color: 'primary' })
  else await revealCreated(saved)
}

/** Confirm a create: toast (with one-tap enable, since bots are saved paused),
 *  then scroll the new card into view and flag it for a highlight. */
async function revealCreated(row: BotRow) {
  justCreatedId.value = row.id
  toast.add({
    title: t('bots.createdToast'),
    description: t('bots.createdToastBody', { title: row.title }),
    icon: 'i-lucide-rocket',
    color: 'primary',
    actions: [{
      label: t('bots.createdToastEnable'),
      icon: 'i-lucide-power',
      color: 'primary',
      onClick: () => {
        const live = bots.value.find((b) => b.id === row.id)
        if (live && !live.enabled) void toggle(live)
      }
    }]
  })
  await nextTick()
  document.querySelector<HTMLElement>(`[data-bot-card="${row.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  setTimeout(() => { if (justCreatedId.value === row.id) justCreatedId.value = null }, 5000)
}

// --- per-bot actions ---
const busyId = ref<string | null>(null)
const runResult = ref<Record<string, RunResult>>({})

async function toggle(c: BotRow) {
  try { await store.setEnabled(c.id, !c.enabled) } catch { /* refetch surfaces state */ }
}
async function run(c: BotRow) {
  busyId.value = c.id
  try {
    runResult.value = { ...runResult.value, [c.id]: await store.runNow(c.id) }
    void inbox.load()
  } catch (e) {
    runResult.value = { ...runResult.value, [c.id]: { mode: 'run', status: 'error', signals: [], logs: [], error: e instanceof Error ? e.message : 'Run failed' } }
  } finally {
    busyId.value = null
  }
}
async function remove(c: BotRow) {
  await store.remove(c.id)
}

// --- monitor dashboard ---
// Spin up a dedicated screen of widgets that watch this bot. The widgets subscribe
// to the bot's `bot:<id>` bus topic, so we first make sure the bot actually fans to
// the bus (adding it if the user only wired notify) — otherwise the monitor would
// stay empty forever. Then we build the widgets, drop them on a fresh screen, and
// reveal the canvas.
const monitorBusyId = ref<string | null>(null)
async function createMonitor(c: BotRow) {
  if (monitorBusyId.value) return
  monitorBusyId.value = c.id
  try {
    const deliveries = normalizeDeliveries(c.delivery)
    if (!deliveries.includes('bus')) {
      await store.update(c.id, { delivery: [...deliveries, 'bus'] })
    }
    const widgets = buildBotMonitor({
      id: c.id,
      title: c.title,
      spec: c.spec as unknown as BotSpec,
      schedule: c.schedule
    })
    const name = t('bots.monitorScreenName', { title: c.title || t('bots.title') })
    const screenId = await dashboards.createScreenWithWidgets(name, widgets)
    if (screenId) {
      botsOpen.value = false
      toast.add({
        title: t('bots.monitorCreated'),
        description: t('bots.monitorCreatedBody', { name }),
        icon: 'i-lucide-layout-dashboard',
        color: 'primary'
      })
    }
  } catch (e) {
    toast.add({
      title: t('bots.monitorFailed'),
      description: e instanceof Error ? e.message : undefined,
      icon: 'i-lucide-triangle-alert',
      color: 'error'
    })
  } finally {
    monitorBusyId.value = null
  }
}

// --- cloud brokers (Tier 2) ---
const cloudError = ref('')
const pendingCloud = ref<Connection | null>(null)
const cloudConsentOpen = ref(false)

// Local broker connections not yet enabled for cloud (matched by venue + label).
const eligibleLocal = computed(() =>
  localConns.value.filter((l) => !cloud.connections.value.some((c) => c.providerId === l.venueId && c.label === l.label))
)

const cloudConsentVenue = computed(() => pendingCloud.value?.label || pendingCloud.value?.venueId || '')
// A broker credential is stored so bots can READ an account; a database credential
// so they can WRITE rows. Different promise, different consent text.
const cloudConsentBody = computed(() => {
  const venue = cloudConsentVenue.value
  return pendingCloud.value && isCloudDbProvider(pendingCloud.value.venueId)
    ? t('bots.cloudConsentDb', { venue })
    : t('bots.cloudConsent', { venue })
})

function enableForCloud(c: Connection) {
  cloudError.value = ''
  pendingCloud.value = c
  cloudConsentOpen.value = true
}
async function confirmEnableCloud() {
  const c = pendingCloud.value
  if (!c) return
  try {
    await cloud.store({
      providerId: c.venueId,
      label: c.label,
      environment: c.environment === 'live' ? 'live' : 'practice',
      accountId: c.defaultAccountId ?? c.accounts?.[0]?.id,
      credentials: c.credentials
    })
  } catch (e) {
    cloudError.value = e instanceof Error ? e.message : 'Could not enable this broker'
  } finally {
    pendingCloud.value = null
  }
}
async function disconnectCloud(id: string) {
  try { await cloud.remove(id) } catch { /* refetch surfaces state */ }
}

function rowSummary(c: BotRow): string {
  const spec = c.spec as unknown as BotSpec
  return `${t('bots.proc.' + spec.processor)} · ${sourceSummary(spec.source)}`
}

// A bot can fan to several outputs; show one icon per wired target.
const DELIVERY_ICON: Record<Delivery, string> = {
  notify: 'i-lucide-bell',
  bus: 'i-lucide-layout-dashboard',
  db: 'i-lucide-database'
}
const deliveriesOf = (c: BotRow): Delivery[] => normalizeDeliveries(c.delivery)
const statusColor = (s: string | null) => (s === 'ok' ? 'success' : s === 'error' ? 'error' : 'neutral')
const relTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '')
const relTimeMs = (ms: number) => new Date(ms).toLocaleString()

// Bot title for an inbox signal (falls back to the id tail).
const titleFor = (botId: string) => bots.value.find((c) => c.id === botId)?.title ?? botId.slice(0, 8)

/** Compact one-line rendering of a signal payload (symbol first, then a few fields). */
function fmtPayload(payload: Record<string, unknown>): string {
  const parts: string[] = []
  for (const [k, v] of Object.entries(payload)) {
    if (k === 'topic' || k === 'symbol' || k === 'time') continue
    if (v == null || typeof v === 'object') continue
    parts.push(`${k} ${typeof v === 'number' ? Number(v.toFixed?.(4) ?? v) : v}`)
    if (parts.length >= 4) break
  }
  return parts.join(' · ')
}
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      botsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: botsOpen ? widthFor('bots') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'bots'" />
    <UiPanelInfoMenu :panel-id="'bots'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('bots') + 'px' }">
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-bot" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('bots.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('bots.close')"
          @click="botsOpen = false"
        />
      </header>

      <div v-if="!auth.isAuthenticated.value" class="min-h-0 flex-1 overflow-y-auto p-2">
        <AccountSignInBenefits compact class="p-1" />
      </div>

      <template v-else>
        <!-- Hold the chrome until the fleet has loaded so we don't flash empty
             tabs before the first-run showcase (or the live panel) decides. -->
        <div v-if="!loaded" class="flex min-h-0 flex-1 items-center justify-center text-dimmed">
          <UIcon name="i-lucide-loader-circle" class="size-5 animate-spin" />
        </div>

        <!-- First-run showcase: sell the product before dumping users into empty
             Fleet / Inbox / Build chrome. Dismissed (or after the first bot) →
             the normal panel below. -->
        <BotsWelcomeShowcase
          v-else-if="showWelcome"
          @create="startFirstBot"
          @describe="startWithAi"
          @dismiss="dismissWelcome"
        />

        <template v-else>
          <!-- Live fleet monitor, docked at the top: a compact glance at the fleet
               (or an invitation to deploy the first bot), with a maximize button that
               opens the full-screen Mission Control cockpit. -->
          <div class="shrink-0 border-b border-default px-3 py-2">
            <BotsFleetMonitor :active="botsOpen" @create="startFirstBot" />
          </div>

          <UiPanelTabs v-model="view" :items="viewItems">
            <template #trailing>
              <UBadge v-if="inbox.unread.value > 0" :label="String(inbox.unread.value)" color="primary" variant="solid" size="sm" />
            </template>
          </UiPanelTabs>

          <div class="min-h-0 flex-1 overflow-y-auto p-2">
            <div class="flex flex-col gap-3">
              <!-- ============ INBOX ============ -->
              <template v-if="view === 'inbox'">
                <!-- Welcome hero when there's nothing in the inbox yet (mirrors the
                     Agents panel's empty state): a decorative bot pipeline + a nudge to
                     build one or open Mission Control. -->
                <div v-if="inbox.loaded.value && inbox.signals.value.length === 0" class="flex flex-col items-center gap-4 px-3 py-6 text-center">
                  <div class="pointer-events-none w-full max-w-[240px] opacity-90">
                    <BotHub :builder="demoBuilder" />
                  </div>
                  <div class="flex flex-col gap-1">
                    <h3 class="text-base font-semibold text-highlighted">{{ $t('bots.inboxWelcome.title') }}</h3>
                    <p class="text-[13px] leading-snug text-muted">{{ $t('bots.inboxWelcome.subtitle') }}</p>
                  </div>
                  <div class="flex w-full max-w-[280px] flex-col gap-2">
                    <UButton block icon="i-lucide-plus" :label="$t('bots.inboxWelcome.cta')" color="primary" variant="subtle" size="sm" @click="view = 'build'" />
                    <UButton block icon="i-lucide-radar" :label="$t('bots.mc.launch')" color="neutral" variant="ghost" size="sm" @click="mcOpen = true" />
                  </div>
                </div>
                <div
                  v-for="s in inbox.signals.value"
                  :key="s.id"
                  class="flex flex-col gap-0.5 rounded-lg border p-2"
                  :class="s.createdAt > seenSnapshot ? 'border-primary/40 bg-primary/5' : 'border-default'"
                >
                  <div class="flex items-center justify-between gap-2">
                    <span class="truncate text-sm font-medium text-highlighted">
                      <UIcon name="i-lucide-bell" class="mr-1 inline size-3 text-primary" />{{ s.topic }}
                    </span>
                    <span class="shrink-0 text-[10px] text-muted">{{ relTimeMs(s.createdAt) }}</span>
                  </div>
                  <p v-if="s.payload.symbol" class="font-mono text-[11px] text-highlighted">{{ s.payload.symbol }}</p>
                  <p class="truncate font-mono text-[11px] text-muted">{{ fmtPayload(s.payload) }}</p>
                  <p class="truncate text-[10px] text-dimmed">{{ titleFor(s.botId) }}</p>
                </div>
              </template>

              <!-- ============ BUILD ============ -->
              <template v-else>
                <!-- Empty Build: AI + recipes own the viewport. Sequence diagram stays
                     behind a recipe pick / generate / "build manually" so first users
                     aren't dropped onto a blank UML stage. -->
                <template v-if="buildHero">
                  <div class="flex flex-col gap-5 px-1 py-3">
                    <BotAiComposer
                      ref="aiComposer"
                      v-model="prompt"
                      hero
                      :generating="generating"
                      :error="genError"
                      @submit="generate"
                    />
                    <div class="h-px bg-default" />
                    <BotStarterRecipes
                      :connections="starterConnections"
                      :active-id="activeStarterId"
                      @apply="applyStarter"
                    />
                    <button
                      type="button"
                      class="mx-auto inline-flex items-center gap-1.5 text-[12px] font-medium text-muted transition hover:text-highlighted"
                      @click="manualBuild = true"
                    >
                      <UIcon name="i-lucide-workflow" class="size-3.5" />
                      {{ $t('bots.buildManually') }}
                    </button>
                  </div>
                </template>

                <template v-else>
                  <BotAiComposer
                    ref="aiComposer"
                    v-model="prompt"
                    :generating="generating"
                    :error="genError"
                    @submit="generate"
                  />

                  <BotStarterRecipes
                    v-if="bots.length === 0"
                    class="pt-1"
                    :connections="starterConnections"
                    :active-id="activeStarterId"
                    @apply="applyStarter"
                  />

                  <p
                    v-if="activeStarterId"
                    class="rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-2 text-[11px] leading-snug text-highlighted"
                  >
                    {{ $t('bots.recipeApplied') }}
                  </p>

                  <!-- Workflow header + pop-out to the full-canvas overlay. -->
                  <div class="flex items-center justify-between pt-1">
                    <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ $t('bots.workflow') }}</span>
                    <div class="flex items-center gap-1">
                      <UButton
                        v-if="bots.length === 0 && manualBuild && creationPhase === 'idle' && !visitedNodes.length && !activeStarterId"
                        :label="$t('bots.hideManual')"
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        @click="manualBuild = false"
                      />
                      <UButton :label="$t('bots.expand')" icon="i-lucide-maximize-2" color="neutral" variant="ghost" size="xs" @click="expanded = true" />
                    </div>
                  </div>

                  <BotBuilderStage
                    :builder="builder"
                    :selected="selectedNode"
                    :connections="cloud.connections.value"
                    :saving="saving"
                    :save-error="saveError"
                    :editing="editing"
                    :visited-nodes="visitedNodes"
                    :creation-phase="creationPhase"
                    :generating="generating"
                    :ai-phase="aiPhase"
                    :gen-error="genError"
                    @select="onSelectNode"
                    @patch="onPatch"
                    @pick-processor="onPickProcessor"
                    @toggle-delivery="onToggleDelivery"
                    @close-drawer="selectedNode = null"
                    @save="saveBot"
                    @new-bot="newBot"
                  />

                  <div
                    v-if="bots.length === 0 && activeStarterId"
                    class="rounded-lg border border-dashed border-default px-2.5 py-2"
                  >
                    <p class="text-[11px] font-semibold text-highlighted">{{ $t('bots.nextSteps.title') }}</p>
                    <p class="mt-0.5 text-[11px] leading-snug text-muted">{{ $t('bots.nextSteps.body') }}</p>
                  </div>

                  <!-- Cloud connections (Tier 2): stored credentials so a bot can watch a
                       real broker account, or append its signals to the user's own database -->
                  <div class="flex flex-col gap-1.5 rounded-lg border border-dashed border-default p-2">
                    <div class="flex items-center gap-1.5">
                      <UIcon name="i-lucide-cloud-cog" class="size-3.5 text-muted" />
                      <span class="text-xs font-semibold text-highlighted">{{ t('bots.cloudConnections') }}</span>
                    </div>
                    <p class="text-[11px] text-muted">{{ t('bots.cloudConnectionsExplainer') }}</p>
                    <p v-if="cloudError" class="text-[11px] text-error">{{ cloudError }}</p>

                    <div v-for="cc in cloud.connections.value" :key="cc.id" class="flex items-center gap-2">
                      <UIcon :name="isCloudDbProvider(cc.providerId) ? 'i-lucide-database' : 'i-lucide-circle-check'" class="size-3 shrink-0 text-success" />
                      <span class="min-w-0 flex-1 truncate text-[11px] text-highlighted">{{ cc.label || cc.providerId }}</span>
                      <span class="shrink-0 text-[10px] text-dimmed">{{ cc.environment || cc.providerId }}</span>
                      <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" square :aria-label="t('bots.disconnect')" @click="disconnectCloud(cc.id)" />
                    </div>

                    <div v-for="lc in eligibleLocal" :key="lc.id" class="flex items-center gap-2">
                      <UIcon :name="isCloudDbProvider(lc.venueId) ? 'i-lucide-database' : 'i-lucide-circle-dashed'" class="size-3 shrink-0 text-muted" />
                      <span class="min-w-0 flex-1 truncate text-[11px] text-muted">{{ lc.label || lc.venueId }}</span>
                      <UButton :label="t('bots.enableCloud')" color="primary" variant="subtle" size="xs" @click="enableForCloud(lc)" />
                    </div>

                    <p v-if="!cloud.connections.value.length && !eligibleLocal.length" class="text-[11px] text-dimmed">
                      {{ t('bots.noEligible') }}
                    </p>
                  </div>

                  <div v-if="bots.length > 0" class="h-px bg-default" />
                </template>

                <div
                  v-for="c in bots"
                  :key="c.id"
                  :data-bot-card="c.id"
                  class="flex flex-col gap-1.5 rounded-lg border p-2 transition-colors duration-300"
                  :class="c.id === justCreatedId
                    ? 'border-primary bg-primary/10 ring-1 ring-primary/40'
                    : c.id === builder.id ? 'border-primary/50 bg-primary/5' : 'border-default'"
                >
                  <div class="flex items-start justify-between gap-2">
                    <button type="button" class="min-w-0 text-left" :title="$t('bots.editBot')" @click="editBot(c)">
                      <p class="truncate text-sm font-medium text-highlighted">{{ c.title }}</p>
                      <p class="truncate font-mono text-[11px] text-muted">{{ rowSummary(c) }}</p>
                    </button>
                    <USwitch :model-value="c.enabled" size="xs" @update:model-value="toggle(c)" />
                  </div>

                  <div class="flex items-center gap-1.5 text-[11px] text-muted">
                    <UBadge :color="statusColor(c.last_status)" variant="subtle" size="sm">
                      {{ c.last_status ?? $t('bots.neverRun') }}
                    </UBadge>
                    <span class="shrink-0">{{ $t('bots.every') }} {{ c.schedule }}</span>
                    <span class="flex shrink-0 items-center gap-0.5">
                      <UIcon
                        v-for="d in deliveriesOf(c)"
                        :key="d"
                        :name="DELIVERY_ICON[d]"
                        class="size-3"
                        :title="d === 'bus' ? $t('bots.deliveryBus') : $t('bots.deliveryNotify')"
                      />
                    </span>
                    <span v-if="c.last_run_at" class="ml-auto shrink-0">{{ relTime(c.last_run_at) }}</span>
                  </div>

                  <!-- Last run result -->
                  <div v-if="runResult[c.id]" class="rounded bg-elevated/50 p-1.5 text-[11px]">
                    <p :class="runResult[c.id]!.status === 'error' ? 'text-error' : 'text-muted'">
                      {{ runResult[c.id]!.error || $t('bots.signalsEmitted', { n: runResult[c.id]!.signals.length }) }}
                    </p>
                  </div>

                  <div class="flex items-center justify-end gap-1">
                    <UButton
                      :label="$t('bots.createMonitor')"
                      icon="i-lucide-layout-dashboard"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      class="mr-auto"
                      :title="$t('bots.createMonitorHint')"
                      :loading="monitorBusyId === c.id"
                      @click="createMonitor(c)"
                    />
                    <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="xs" square :aria-label="$t('bots.editBot')" @click="editBot(c)" />
                    <UButton
                      :label="$t('bots.runNow')"
                      icon="i-lucide-play"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      :loading="busyId === c.id"
                      @click="run(c)"
                    />
                    <UButton icon="i-lucide-trash-2" color="error" variant="ghost" size="xs" square :aria-label="$t('bots.delete')" @click="remove(c)" />
                  </div>
                </div>
              </template>
            </div>
          </div>
        </template>

        <!-- Full-canvas builder: the same shared draft, with room to wire it up. -->
        <UiModal
          v-model:open="expanded"
          :title="$t('bots.builderTitle')"
          :description="$t('bots.buildHint')"
          :ui="{ content: 'max-w-4xl' }"
        >
          <template #body>
            <div class="flex flex-col gap-4">
              <BotAiComposer
                v-model="prompt"
                :generating="generating"
                :error="genError"
                @submit="generate"
              />
              <BotStarterRecipes
                v-if="bots.length === 0"
                :connections="starterConnections"
                :active-id="activeStarterId"
                @apply="applyStarter"
              />
              <BotBuilderStage
                expanded
                :builder="builder"
                :selected="selectedNode"
                :connections="cloud.connections.value"
                :saving="saving"
                :save-error="saveError"
                :editing="editing"
                :visited-nodes="visitedNodes"
                :creation-phase="creationPhase"
                :generating="generating"
                :ai-phase="aiPhase"
                :gen-error="genError"
                @select="onSelectNode"
                @patch="onPatch"
                @pick-processor="onPickProcessor"
                @toggle-delivery="onToggleDelivery"
                @close-drawer="selectedNode = null"
                @save="saveBot"
                @new-bot="newBot"
              />
            </div>
          </template>
        </UiModal>

        <!-- The full-screen fleet cockpit. Mounted inside the authenticated branch
             so it tears down (and stops its Realtime channel) on sign-out; it
             teleports to <body> via its modal, so nesting in this narrow aside is
             fine. -->
        <BotsMissionControl />

        <UiConfirmModal
          v-model:open="cloudConsentOpen"
          :title="$t('bots.cloudConsentTitle', { venue: cloudConsentVenue })"
          :description="cloudConsentBody"
          :confirm-label="$t('bots.enableCloud')"
          confirm-color="primary"
          confirm-icon="i-lucide-cloud-upload"
          :cancel-label="$t('bots.cloudConsentCancel')"
          @confirm="confirmEnableCloud"
          @update:open="(v) => { if (!v) pendingCloud = null }"
        />
      </template>
    </div>
  </aside>
</template>

