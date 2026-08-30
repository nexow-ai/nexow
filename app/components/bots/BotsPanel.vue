<script setup lang="ts">
// The Bots side panel — a top-level panel (after Library) that graduated from an
// Account tab. Signed out: the same sign-in pitch as Account → Profile. Signed in,
// three sub-views:
//   - My bots: the saved fleet (run / enable / edit / delete) — the default view,
//     where a fresh deploy lands and highlights its card.
//   - Inbox:   received alerts (notify-delivery signals) — the "where do I get it".
//   - Create:  three equal on-ramps into ONE guided form: describe it with AI,
//     start from a template (BotStarterRecipes), or fill the form by hand
//     (BotGuidedForm — essentials expanded, every optional setting collapsed
//     behind a disclosure that reads its default back).
// A bot's DELIVERY decides where its signals go: notify → this inbox, bus →
// widgets. Condition processors default to notify; digests to bus.
import { generateBot } from '~/composables/codegen/useBotAI'
import { AiStreamInterruptedError, AiUnavailableError, InsufficientCreditsError } from '~/codegen/credits'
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
  type BotBuilder
} from '~/bots/builder'
import type { ProcessorKind } from '~/bots/contract'
import type { BotStarter, StarterRequirement } from '~/bots/starters'
import { buildBotMonitor } from '~/bots/monitorWidgets'
import { botAssetPayload } from '~/marketplace/botAssets'
import type { ShareMeta } from '~/composables/marketplace/useShareDialog'
import BotsMissionControl from './mission-control/BotsMissionControl.vue'
import BotsFleetMonitor from './mission-control/BotsFleetMonitor.vue'
import BotsWelcomeShowcase from './BotsWelcomeShowcase.vue'
import BotAiComposer from './BotAiComposer.vue'
import BotStarterRecipes from './BotStarterRecipes.vue'
import BotHub from './BotHub.vue'
import BotGuidedForm from './BotGuidedForm.vue'
import BotSpecPreview from './BotSpecPreview.vue'
import BotHealthLine from './BotHealthLine.vue'
import BotWorkbench from './BotWorkbench.vue'
import { summarizeBuilder } from '~/bots/summary'
import { builderToDoc, serializeBotDoc } from '~/bots/source'

const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })
const { botsOpen, activeBotId } = useBotsPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
// `panelExpanded`, not `expanded`: this file already owns an `expanded` for the
// builder's full-canvas overlay, which is a different surface entirely.
const panelExpanded = computed(() => botsOpen.value && isPanelExpanded('bots'))
const panelInfo = usePanelInfoMenu('bots')
const store = useBots()
const { bots, loaded } = store
// Agent names for inbox items whose source is 'agent'.
const agentsStore = useAgents()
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

const view = ref<'bots' | 'inbox' | 'build'>('bots')
// Snapshot the read watermark when the inbox opens, so items that were unread stay
// highlighted for this viewing even though we immediately clear the unread badge.
const seenSnapshot = ref(0)

function refresh() {
  if (!auth.isAuthenticated.value) return
  void store.load()
  void inbox.load()
  // Agent names for inbox items with source 'agent' (loads once, cheap after).
  void agentsStore.load()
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
  { value: 'bots', label: t('bots.tabBots'), icon: 'i-lucide-bot' },
  { value: 'inbox', label: t('bots.tabInbox'), icon: 'i-lucide-inbox' },
  { value: 'build', label: t('bots.tabBuild'), icon: 'i-lucide-plus' }
])

// --- visual builder ---
const prompt = ref('')
const generating = ref(false)
const genError = ref('')
const saveError = ref('')
const saving = ref(false)

// The working draft the guided form edits. `id` is null for a new bot, set when
// editing an existing one.
const builder = reactive<BotBuilder>(emptyBuilder())
const editing = computed(() => builder.id !== null)

// The draft's commit history. Every save from this panel goes through it, so a bot's
// configuration is never overwritten without a record of what it was — see
// ~/composables/bots/useBotVersions.
const versions = useBotVersions(() => builder.id)
// The draft as a source document, so a first chat turn on a never-saved bot starts from
// what the user has already filled in rather than from nothing.
const draftDoc = computed(() => builderToDoc(builder))

// A second binding, aimed at a bot that is NOT the one being edited — used once, to start
// the history of a bot the instant it is created. It exists because `useBotVersions` is
// bound to a getter at setup time and a composable cannot be instantiated after an await
// (there is no Nuxt instance to read from by then). Its `load()` mints the first commit
// from the row when the bot has none, which is exactly the seeding a fresh bot needs.
const seedingBotId = ref<string | null>(null)
const historySeeder = useBotVersions(() => seedingBotId.value)
// The bot that was just created: highlights its card for a beat and scrolls it into
// view. The saved list sits at the BOTTOM of a long panel, so without this a
// successful create happens entirely off-screen.
const justCreatedId = ref<string | null>(null)
// The full-canvas overlay: same shared draft, just more room to wire it up.
const expanded = ref(false)

// Empty Build: AI + templates own the viewport. The form stays hidden until the
// user picks a template, generates, or opens the blank form.
const manualBuild = ref(false)
const aiComposer = ref<{ focus: () => void } | null>(null)
const activeStarterId = ref<string | null>(null)
// Templates are always reachable: shown open while the fleet is empty, tucked
// behind this toggle once the user has bots (they used to vanish forever after
// the first create — the opposite of appetizing).
const templatesOpen = ref(false)
// Recipes and codegen pick a bot's SOURCE from broker connections, and the
// database templates need the db ones — so the gallery sees the full set while
// codegen keeps only brokers.
const accountCloudConns = computed(() => cloud.connections.value.filter((c) => !isCloudDbProvider(c.providerId)))
const starterConnections = computed(() =>
  cloud.connections.value.map((c) => ({ id: c.id, providerId: c.providerId, accountId: c.accountId }))
)
const buildHero = computed(() =>
  loaded.value
  && bots.value.length === 0
  && !manualBuild.value
  && !generating.value
)

function loadBuilder(b: BotBuilder) {
  Object.assign(builder, b)
}
function newBot() {
  loadBuilder(emptyBuilder())
  saveError.value = ''
  manualBuild.value = false
  activeStarterId.value = null
}
// "New bot" from the My bots tab: fresh draft, over to Create.
function newFromList() {
  newBot()
  view.value = 'build'
}
function editBot(c: BotRow) {
  loadBuilder(rowToBuilder(c))
  saveError.value = ''
  activeStarterId.value = null
  manualBuild.value = true
  view.value = 'build'
  // Publish the selection so the URL can mirror it (`/?bots=<id>`).
  activeBotId.value = c.id
}

// `/?bots=<id>` asks for a bot the list may not have loaded yet, so the request is
// re-checked as the fleet arrives. Cleared once honoured, or the panel could never
// move off that bot.
watch([activeBotId, bots], ([wanted, list]) => {
  if (!wanted || builder.id === wanted) return
  const found = list.find((b) => b.id === wanted)
  if (found) editBot(found)
}, { immediate: true })
/** A chat turn CREATED the bot (the first message on a blank draft). Bind the panel to
 *  the new row so every other tab — the form, the code editor, the rail — is looking at
 *  the same bot the conversation just made. */
async function onWorkbenchCreated(id: string) {
  await store.load()
  const row = bots.value.find((b) => b.id === id)
  if (!row) return
  loadBuilder(rowToBuilder(row))
  activeBotId.value = id
  manualBuild.value = true
}

/** The running configuration changed underneath the form — a commit from the code editor
 *  or the chat, or a restore from the rail. Re-read the row so the form is not still
 *  showing the fields of a version that is no longer running. */
function onWorkbenchChanged() {
  if (!builder.id) return
  const row = bots.value.find((b) => b.id === builder.id)
  if (row) loadBuilder(rowToBuilder(row))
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

/** Apply a no-AI template into the working draft and reveal the guided form. */
function applyStarter(next: BotBuilder, starter: BotStarter) {
  loadBuilder(next)
  activeStarterId.value = starter.id
  manualBuild.value = true
  genError.value = ''
  saveError.value = ''
}

// A locked template (or the form's "connect" nudge) points at the cloud
// connections card: reveal the full build view, scroll there, and pulse it so
// the eye lands on the right spot.
const cloudPulse = ref(false)
function focusCloudConnections(_requires?: StarterRequirement) {
  manualBuild.value = true
  nextTick(() => {
    document.querySelector<HTMLElement>('[data-bots-cloud]')?.scrollIntoView({ block: 'center', behavior: 'smooth' })
    cloudPulse.value = true
    setTimeout(() => { cloudPulse.value = false }, 2400)
  })
}

// --- guided form interactions ---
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
  try {
    const res = await generateBot(p, {
      connections: accountCloudConns.value.map((c) => ({ id: c.id, provider: c.providerId, accountId: c.accountId }))
    })
    if (!res.spec) {
      genError.value = res.error ?? 'Generation failed'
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
      // connection and table (and a webhook its URL) only the user can name,
      // so both sinks start unwired.
      dbSink: null,
      webhookSink: null
    })
    activeStarterId.value = null
    manualBuild.value = true
    prompt.value = ''
  } catch (e) {
    // Platform mode out of credits: point to the top-up / upgrade path like the other
    // AI surfaces, instead of surfacing the raw "insufficient_credits" string.
    if (e instanceof InsufficientCreditsError) genError.value = t('bots.needCredits')
    // The provider was down/busy, or the stream died before the model said anything.
    // Both carry a machine code as their message ('ai_unavailable') — printing that
    // verbatim tells the user nothing and reads like a crash.
    else if (e instanceof AiUnavailableError || e instanceof AiStreamInterruptedError) genError.value = t('bots.aiUnavailable')
    else genError.value = e instanceof Error ? e.message : 'Generation failed'
    prompt.value = p
  } finally {
    generating.value = false
  }
}

// ── deploy confirmation ───────────────────────────────────────────────────────
// The single primary CTA: the form's "Deploy bot" opens this dialog — the bot in
// one sentence, a live test against real data, and a start-immediately switch —
// and Deploy inside it is what actually creates. Editing skips it (Save is Save).
const deployOpen = ref(false)
const startEnabled = ref(true)
const deploySummary = computed(() => {
  const isAccount = !!builder.source.connectionId
  const name = isAccount
    ? (accountCloudConns.value.find((c) => c.id === builder.source.connectionId)?.label || builder.source.provider)
    : (builder.source.symbol || '—')
  return summarizeBuilder(builder, t, name)
})

/** Validate the draft; surface the reason inline and return false if unsaveable. */
function draftValid(): boolean {
  const check = validateSpec(builderToSpec(builder))
  if (!check.ok) { saveError.value = check.error; return false }
  // validateSpec covers the processor spec; delivery config (the db/webhook
  // sinks) sits outside it, and the bots table has matching constraints — so
  // catch it here with a message instead of letting Postgres reject the insert.
  const deliveryErr = deliveryConfigError(builder)
  if (deliveryErr) { saveError.value = t('bots.' + deliveryErr); return false }
  return true
}

function onFormSave() {
  if (editing.value) { void saveBot(); return }
  if (!draftValid()) return
  saveError.value = ''
  startEnabled.value = true
  deployOpen.value = true
}

async function confirmDeploy() {
  const ok = await saveBot({ enable: startEnabled.value })
  if (ok) {
    deployOpen.value = false
    expanded.value = false
  }
}

async function saveBot(opts?: { enable?: boolean }): Promise<boolean> {
  if (saving.value) return false
  if (!draftValid()) return false
  saving.value = true
  saveError.value = ''
  const payload = {
    title: builder.title || t('bots.untitled'),
    spec: builderToSpec(builder),
    schedule: builder.schedule,
    delivery: builder.delivery,
    dbSink: builder.dbSink ? { ...builder.dbSink } : null,
    webhookSink: builder.webhookSink ? { ...builder.webhookSink } : null
  }
  const wasEditing = builder.id !== null
  // Held outside the try so a hiccup while CONFIRMING a save can't be mistaken for
  // the save itself failing.
  let saved: BotRow | null = null
  try {
    if (wasEditing) {
      // Editing goes through the history, not straight at the row: a bot's configuration
      // is the thing it acts on unattended, so replacing it has to leave a record of what
      // it replaced. `commit` writes the version AND applies it to the row, so this is
      // still one user-visible save.
      const res = await versions.commit({
        prompt: t('bots.formEdit'),
        code: serializeBotDoc(builderToDoc(builder)),
        origin: 'manual'
      })
      // `applied`, not `version`: the save succeeded the moment the bot's configuration
      // changed. A history write that failed is worth surfacing, but it is not a reason
      // to tell the user their edit was lost when the bot is already running it.
      if (!res.applied) throw new Error(versions.error.value ?? t('bots.saveFailed'))
      saved = store.bots.value.find((b) => b.id === builder.id) ?? null
    } else {
      saved = await store.create({ ...payload, enabled: opts?.enable ?? false })
      // Start its history at what it was deployed as, so the record reaches back to the
      // bot's first breath rather than beginning at whatever is edited next.
      seedingBotId.value = saved.id
      await historySeeder.load()
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Could not save'
    saveError.value = msg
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
  if (!saved) return false
  if (wasEditing) {
    toast.add({ title: t('bots.savedToast'), icon: 'i-lucide-check', color: 'primary' })
    // Back to the fleet so the updated card is what they see next.
    view.value = 'bots'
  } else {
    // Hand back a blank draft right away — the toast + card highlight below carry
    // the confirmation, so the form doesn't need to hold the finished state.
    newBot()
    await revealCreated(saved)
  }
  return true
}

/** Confirm a create: toast (one-tap enable when deployed paused, plus a one-tap
 *  monitor dashboard), then land on My bots with the new card scrolled into view
 *  and highlighted — the deploy's receipt, instead of an off-screen list. */
async function revealCreated(row: BotRow) {
  justCreatedId.value = row.id
  view.value = 'bots'
  toast.add({
    title: t('bots.createdToast'),
    description: t(row.enabled ? 'bots.createdToastBodyLive' : 'bots.createdToastBody', { title: row.title }),
    icon: 'i-lucide-rocket',
    color: 'primary',
    actions: [
      ...(row.enabled
        ? []
        : [{
            label: t('bots.createdToastEnable'),
            icon: 'i-lucide-power',
            color: 'primary' as const,
            onClick: () => {
              const live = bots.value.find((b) => b.id === row.id)
              if (live && !live.enabled) void toggle(live)
            }
          }]),
      {
        label: t('bots.createMonitor'),
        icon: 'i-lucide-layout-dashboard',
        color: 'neutral' as const,
        onClick: () => {
          const live = bots.value.find((b) => b.id === row.id)
          if (live) void createMonitor(live)
        }
      }
    ]
  })
  await nextTick()
  document.querySelector<HTMLElement>(`[data-bot-card="${row.id}"]`)?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  setTimeout(() => { if (justCreatedId.value === row.id) justCreatedId.value = null }, 5000)
}

// --- per-bot actions ---
const busyId = ref<string | null>(null)
const resumingId = ref<string | null>(null)
const runResult = ref<Record<string, RunResult>>({})

async function toggle(c: BotRow) {
  try { await store.setEnabled(c.id, !c.enabled) } catch { /* refetch surfaces state */ }
}

/** Bring back a bot the executor auto-paused: clears its failure streak and the
 *  backoff it had accumulated, and makes it due immediately (see useBots.update),
 *  so the user sees whether their fix worked within a minute instead of hours. */
async function resumeBot(c: BotRow) {
  resumingId.value = c.id
  try {
    await store.resume(c.id)
    toast.add({ title: t('bots.health.resumedToast', { title: c.title }), color: 'success', icon: 'i-lucide-play' })
  } catch (e) {
    toast.add({
      title: t('bots.health.resumeFailed'),
      description: e instanceof Error ? e.message : undefined,
      color: 'error',
      icon: 'i-lucide-triangle-alert'
    })
  } finally {
    resumingId.value = null
  }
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

// --- publish to marketplace ---
// A bot ships as a declarative spec with the private parts stripped
// (botAssetPayload): no connection ids, no wallet addresses, no webhook/db sinks.
// Installers get it paused and wire in their own.
const { publish, publishing } = useAssetPublish()
const { savedWallet, requireAccount } = useShareDialog()
// shallowRef: a deep ref over a Database Row type recurses through its Json
// columns and trips TS2589; the target is only ever swapped whole anyway.
const publishTarget = shallowRef<BotRow | null>(null)
const publishOpen = ref(false)

function publishBot(c: BotRow) {
  if (!requireAccount()) return
  publishTarget.value = c
  publishOpen.value = true
}

const publishSummary = computed(() => (publishTarget.value ? rowSummary(publishTarget.value) : ''))

async function onPublishBot(meta: ShareMeta) {
  const target = publishTarget.value
  if (!target) return
  const payload = botAssetPayload(target)
  if (!payload) {
    toast.add({ title: t('marketplace.publish.failed'), icon: 'i-lucide-triangle-alert', color: 'error' })
    return
  }
  const { result, error } = await publish({
    kind: 'bot',
    payload,
    description: meta.description,
    category: meta.category,
    subcategory: meta.subcategory,
    tags: meta.tags,
    connectors: [payload.source.provider],
    listInMarketplace: true,
    shareToFeed: false,
    priceUsdc: meta.priceUsdc,
    sellerWallet: meta.sellerWallet,
    media: meta.media,
    royaltyBps: meta.royaltyBps
  })
  if (error || !result) {
    toast.add({ title: t('marketplace.publish.failed'), icon: 'i-lucide-triangle-alert', color: 'error' })
    return
  }
  publishOpen.value = false
  toast.add({
    title: t('marketplace.publish.published', { version: result.version }),
    icon: 'i-lucide-store',
    color: 'primary'
  })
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
  webhook: 'i-lucide-webhook',
  db: 'i-lucide-database'
}
const deliveriesOf = (c: BotRow): Delivery[] => normalizeDeliveries(c.delivery)
const statusColor = (s: string | null) => (s === 'ok' ? 'success' : s === 'error' ? 'error' : 'neutral')
const relTime = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : '')
const relTimeMs = (ms: number) => new Date(ms).toLocaleString()

// Emitter title for an inbox signal: bot title, or the agent's name for signals
// with source 'agent' (agent ids live in the agents store, not the fleet).
const titleFor = (s: { botId: string, source?: 'bot' | 'agent' }) => {
  if (s.source === 'agent') {
    return agentsStore.agents.value.find((a) => a.id === s.botId)?.name ?? s.botId.slice(0, 8)
  }
  return bots.value.find((c) => c.id === s.botId)?.title ?? s.botId.slice(0, 8)
}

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
      !panelExpanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      botsOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: botsOpen ? widthFor('bots') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !panelExpanded" :panel-id="'bots'" />
    <UiPanelInfoMenu :panel-id="'bots'" />
    <div
      class="flex flex-col"
      :class="panelExpanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="panelExpanded ? undefined : { width: widthFor('bots') + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-bot" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('bots.title') }}</span>
        </div>
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'bots'" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('bots.close')"
            @click="botsOpen = false"
          />
        </div>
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

          <!-- Not flush: the fleet monitor above holds these tabs off the title
               bar, so the row stands on a rule of its own. -->
          <UiPanelTabs v-model="view" :items="viewItems" :flush="false">
            <template #trailing>
              <UBadge v-if="inbox.unread.value > 0" :label="String(inbox.unread.value)" color="primary" variant="solid" size="sm" />
            </template>
          </UiPanelTabs>

          <!-- Inbox and the fleet are plain lists, so the panel body scrolls them. Build is
               the WORKBENCH, whose tabs (chat, code) size themselves to the panel and scroll
               inside — so for that view the body stops scrolling and hands over its height. -->
          <div
            class="min-h-0 flex-1 p-2"
            :class="view === 'build' ? 'overflow-hidden' : 'overflow-y-auto'"
          >
            <div class="flex min-h-0 flex-col gap-3" :class="view === 'build' ? 'h-full' : ''">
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
                      <UIcon :name="s.source === 'agent' ? 'i-lucide-brain-circuit' : 'i-lucide-bell'" class="mr-1 inline size-3 text-primary" />{{ s.topic }}
                    </span>
                    <span class="shrink-0 text-[10px] text-muted">{{ relTimeMs(s.createdAt) }}</span>
                  </div>
                  <p v-if="s.payload.symbol" class="font-mono text-[11px] text-highlighted">{{ s.payload.symbol }}</p>
                  <p class="truncate font-mono text-[11px] text-muted">{{ fmtPayload(s.payload) }}</p>
                  <p class="truncate text-[10px] text-dimmed">{{ titleFor(s) }}</p>
                </div>
              </template>

              <!-- ============ CREATE ============ -->
              <template v-else-if="view === 'build'">
                <!-- Bot | Chat | Code | Runs — the same authoring surface a widget has.
                     Everything that was here before is the "Bot" tab: the on-ramps, the
                     guided form and the cloud connections still own that screen. What is
                     new sits beside it — the conversation that built the bot, its source,
                     and what it actually did. -->
                <BotWorkbench
                  :bot-id="builder.id"
                  :draft-doc="draftDoc"
                  class="min-h-0 flex-1"
                  @created="onWorkbenchCreated"
                  @changed="onWorkbenchChanged"
                >
                  <template #bot>
                    <div class="flex flex-col gap-3">
                <!-- Empty Build: AI + templates own the viewport. The form stays
                     behind a template pick / generate / "start from scratch" so
                     first users see the easy on-ramps, not a wall of fields. -->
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
                      @connect="focusCloudConnections"
                    />
                    <button
                      type="button"
                      class="mx-auto inline-flex items-center gap-1.5 text-[12px] font-medium text-muted transition hover:text-highlighted"
                      @click="manualBuild = true"
                    >
                      <UIcon name="i-lucide-list-plus" class="size-3.5" />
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

                  <!-- Templates stay one tap away even after the first bot. -->
                  <div v-if="bots.length > 0" class="flex items-center justify-between pt-1">
                    <button
                      type="button"
                      class="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide text-dimmed transition hover:text-highlighted"
                      :aria-expanded="templatesOpen"
                      @click="templatesOpen = !templatesOpen"
                    >
                      <UIcon name="i-lucide-sparkles" class="size-3.5" />
                      {{ $t('bots.starters.title') }}
                      <UIcon name="i-lucide-chevron-down" class="size-3.5 transition-transform" :class="templatesOpen ? 'rotate-180' : ''" />
                    </button>
                  </div>
                  <BotStarterRecipes
                    v-if="bots.length === 0 || templatesOpen"
                    class="pt-1"
                    :connections="starterConnections"
                    :active-id="activeStarterId"
                    @apply="applyStarter"
                    @connect="focusCloudConnections"
                  />

                  <p
                    v-if="activeStarterId"
                    class="rounded-lg border border-primary/30 bg-primary/5 px-2.5 py-2 text-[11px] leading-snug text-highlighted"
                  >
                    {{ $t('bots.recipeApplied') }}
                  </p>

                  <!-- Form header + pop-out to the full-canvas overlay. -->
                  <div class="flex items-center justify-between pt-1">
                    <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">
                      {{ editing ? $t('bots.editingTitle', { title: builder.title || $t('bots.title') }) : $t('bots.formTitle') }}
                    </span>
                    <UButton :label="$t('bots.expand')" icon="i-lucide-maximize-2" color="neutral" variant="ghost" size="xs" @click="expanded = true" />
                  </div>

                  <BotGuidedForm
                    :builder="builder"
                    :connections="cloud.connections.value"
                    :saving="saving"
                    :save-error="saveError"
                    :editing="editing"
                    @patch="onPatch"
                    @pick-processor="onPickProcessor"
                    @toggle-delivery="onToggleDelivery"
                    @connect="focusCloudConnections"
                    @save="onFormSave"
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
                  <div
                    data-bots-cloud
                    class="flex flex-col gap-1.5 rounded-lg border border-dashed p-2 transition-[border-color,box-shadow] duration-300"
                    :class="cloudPulse ? 'border-primary/60 ring-2 ring-primary/30' : 'border-default'"
                  >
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
                </template>
                    </div>
                  </template>
                </BotWorkbench>
              </template>

              <!-- ============ MY BOTS ============ -->
              <template v-else>
                <UButton
                  block
                  icon="i-lucide-plus"
                  :label="$t('bots.myBots.new')"
                  color="neutral"
                  variant="soft"
                  size="xs"
                  @click="newFromList"
                />

                <div v-if="bots.length === 0" class="flex flex-col items-center gap-3 px-3 py-8 text-center">
                  <UIcon name="i-lucide-bot" class="size-8 text-dimmed" />
                  <p class="text-[13px] leading-snug text-muted">{{ $t('bots.myBots.empty') }}</p>
                  <UButton
                    icon="i-lucide-sparkles"
                    :label="$t('bots.myBots.cta')"
                    color="primary"
                    variant="subtle"
                    size="sm"
                    @click="startFirstBot"
                  />
                </div>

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
                    <UTooltip :text="$t('bots.editBot')">
                      <button type="button" class="min-w-0 text-left" @click="editBot(c)">
                        <p class="truncate text-sm font-medium text-highlighted">{{ c.title }}</p>
                        <p class="truncate font-mono text-[11px] text-muted">{{ rowSummary(c) }}</p>
                      </button>
                    </UTooltip>
                    <USwitch :model-value="c.enabled" size="xs" @update:model-value="toggle(c)" />
                  </div>

                  <div class="flex items-center gap-1.5 text-[11px] text-muted">
                    <UBadge :color="statusColor(c.last_status)" variant="subtle" size="sm">
                      {{ c.last_status ?? $t('bots.neverRun') }}
                    </UBadge>
                    <span class="shrink-0">{{ $t('bots.every') }} {{ c.schedule }}</span>
                    <span class="flex shrink-0 items-center gap-0.5">
                      <UTooltip
                        v-for="d in deliveriesOf(c)"
                        :key="d"
                        :text="$t('bots.mc.outputs.' + (d === 'notify' ? 'inbox' : d === 'bus' ? 'widgets' : d))"
                      >
                        <UIcon
                          :name="DELIVERY_ICON[d]"
                          class="size-3"
                        />
                      </UTooltip>
                    </span>
                    <span v-if="c.last_run_at" class="ml-auto shrink-0">{{ relTime(c.last_run_at) }}</span>
                  </div>

                  <!-- Health: why it's paused / retrying / overdue, and the fix. -->
                  <BotHealthLine
                    :bot="c"
                    :resuming="resumingId === c.id"
                    @resume="resumeBot(c)"
                  />

                  <!-- Last run result -->
                  <div v-if="runResult[c.id]" class="rounded bg-elevated/50 p-1.5 text-[11px]">
                    <p :class="runResult[c.id]!.status === 'error' ? 'text-error' : 'text-muted'">
                      {{ runResult[c.id]!.error || $t('bots.signalsEmitted', { n: runResult[c.id]!.signals.length }) }}
                    </p>
                  </div>

                  <div class="flex items-center justify-end gap-1">
                    <UTooltip :text="$t('bots.createMonitorHint')">
                      <UButton
                        :label="$t('bots.createMonitor')"
                        icon="i-lucide-layout-dashboard"
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        class="mr-auto"
                        :loading="monitorBusyId === c.id"
                        @click="createMonitor(c)"
                      />
                    </UTooltip>
                    <UButton icon="i-lucide-pencil" color="neutral" variant="ghost" size="xs" square :aria-label="$t('bots.editBot')" @click="editBot(c)" />
                    <UTooltip :text="$t('bots.publish')">
                      <UButton
                        icon="i-lucide-upload"
                        color="neutral"
                        variant="ghost"
                        size="xs"
                        square
                        :aria-label="$t('bots.publish')"
                        @click="publishBot(c)"
                      />
                    </UTooltip>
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

        <!-- Deploy confirmation: the bot in one sentence, a live test against real
             data, and the start-immediately switch. THE create step — the form's
             Deploy button only opens this. -->
        <UiModal
          v-model:open="deployOpen"
          :title="$t('bots.deployTitle')"
          :description="builder.title || $t('bots.untitled')"
          :ui="{ content: 'max-w-md' }"
        >
          <template #body>
            <div class="flex flex-col gap-3" data-bots-deploy-modal>
              <div class="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2">
                <UIcon name="i-lucide-audio-lines" class="mt-0.5 size-3.5 shrink-0 text-primary" />
                <p class="min-w-0 text-[12px] leading-snug text-highlighted">{{ deploySummary }}</p>
              </div>

              <BotSpecPreview :builder="builder" auto />

              <div class="flex items-center justify-between gap-2 rounded-lg border border-default px-2.5 py-2">
                <div class="min-w-0">
                  <p class="text-[12px] font-medium text-highlighted">{{ $t('bots.deployStartNow') }}</p>
                  <p class="text-[10px] leading-snug text-dimmed">{{ $t('bots.deployStartNowHint') }}</p>
                </div>
                <USwitch v-model="startEnabled" size="sm" />
              </div>

              <p v-if="saveError" class="text-[11px] text-error">{{ saveError }}</p>

              <div class="flex items-center justify-end gap-2">
                <UButton :label="$t('bots.cloudConsentCancel')" color="neutral" variant="ghost" size="xs" @click="deployOpen = false" />
                <UButton
                  :label="$t('bots.deployConfirm')"
                  icon="i-lucide-rocket"
                  color="primary"
                  size="xs"
                  :loading="saving"
                  @click="confirmDeploy"
                />
              </div>
            </div>
          </template>
        </UiModal>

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
                @connect="() => { expanded = false; focusCloudConnections() }"
              />
              <div class="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,380px)_minmax(0,1fr)]">
                <!-- Live preview: the draft as a glowing radial, wired outputs lit. -->
                <div class="hidden lg:block">
                  <BotHub :builder="builder" expanded class="sticky top-2" />
                </div>
                <BotGuidedForm
                  expanded
                  :builder="builder"
                  :connections="cloud.connections.value"
                  :saving="saving"
                  :save-error="saveError"
                  :editing="editing"
                  @patch="onPatch"
                  @pick-processor="onPickProcessor"
                  @toggle-delivery="onToggleDelivery"
                  @connect="() => { expanded = false; focusCloudConnections() }"
                  @save="onFormSave"
                  @new-bot="newBot"
                />
              </div>
            </div>
          </template>
        </UiModal>

        <!-- The full-screen fleet cockpit. Mounted inside the authenticated branch
             so it tears down (and stops its Realtime channel) on sign-out; it
             teleports to <body> via its modal, so nesting in this narrow aside is
             fine. -->
        <BotsMissionControl />

        <!-- Publish a bot to the marketplace: same dialog screens/workspaces use,
             with the bot's one-line spec as the summary. No feed post for bots. -->
        <MarketplaceShareAssetModal
          v-model:open="publishOpen"
          kind="bot"
          :title="publishTarget?.title ?? ''"
          :widget-count="0"
          :summary="publishSummary"
          category="monitoring"
          :saved-wallet="savedWallet"
          :publishing="publishing"
          @publish="onPublishBot"
        />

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

