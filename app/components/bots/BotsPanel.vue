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
import type { RunResult, BotRow } from '~/composables/bots/useBots'
import { listConnections } from '~/connections/connectionDb'
import type { Connection } from '~/connections/connectionTypes'
import {
  emptyBuilder,
  withProcessor,
  builderToSpec,
  rowToBuilder,
  sourceSummary,
  toggleDelivery,
  type BotBuilder,
  type BotNodeId
} from '~/bots/builder'
import type { ProcessorKind } from '~/bots/contract'
import type { CreationPhase } from '~/bots/creationSequence'
import BotsMissionControl from './mission-control/BotsMissionControl.vue'
import BotsFleetMonitor from './mission-control/BotsFleetMonitor.vue'
import BotsWelcomeShowcase from './BotsWelcomeShowcase.vue'

const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })
const { botsOpen } = useBotsPanel()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('bots')
const store = useBots()
const { bots, loaded } = store
const inbox = useBotInbox()
const cloud = useBotConnections()
const { mcOpen } = useBotsMissionControl()
const { dismissed: welcomeDismissed, dismiss: dismissWelcome } = useBotsWelcome()

// First-run pitch: empty fleet + intro not skipped yet. Creating a bot hides it
// naturally; Skip / CTAs persist the dismiss so power users keep the panel chrome.
const showWelcome = computed(() => loaded.value && bots.value.length === 0 && !welcomeDismissed.value)

// Decorative bot graph for the empty-inbox welcome hero (both outputs lit so the
// little pipeline reads full + alive) — the Bots analog of the Agents preview radial.
const demoBuilder = { ...emptyBuilder(), delivery: ['notify', 'bus'] as Delivery[] }

// Local connections eligible to be enabled for cloud (Tier-2 broker venues).
const localConns = ref<Connection[]>([])

const view = ref<'inbox' | 'build'>('inbox')
// Snapshot the read watermark when the inbox opens, so items that were unread stay
// highlighted for this viewing even though we immediately clear the unread badge.
const seenSnapshot = ref(0)

function refresh() {
  if (!auth.isAuthenticated.value) return
  void store.load()
  void inbox.load()
  void cloud.load()
  void listConnections().then((c) => { localConns.value = c.filter((x) => isCloudAccountProvider(x.venueId)) })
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
// The full-canvas overlay: same shared draft, just more room to wire it up.
const expanded = ref(false)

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
}
function editBot(c: BotRow) {
  loadBuilder(rowToBuilder(c))
  selectedNode.value = 'processor'
  saveError.value = ''
  visitedNodes.value = ['source', 'trigger', 'processor', 'out-notify', 'out-bus']
  creationPhase.value = 'configuring'
  view.value = 'build'
}
// From the fleet monitor's empty state / welcome CTA: jump into building the first bot.
function startFirstBot() {
  dismissWelcome()
  newBot()
  view.value = 'build'
}
// Welcome "Describe with AI": open Build focused on the AI prompt shortcut.
function startWithAi() {
  dismissWelcome()
  newBot()
  view.value = 'build'
  nextTick(() => {
    const el = document.querySelector<HTMLTextAreaElement>('[data-bots-ai-prompt] textarea, textarea[data-bots-ai-prompt]')
      ?? document.querySelector<HTMLTextAreaElement>('[data-bots-ai-prompt]')
    el?.focus()
  })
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

async function generate() {
  const p = prompt.value.trim()
  if (!p || generating.value) return
  generating.value = true
  genError.value = ''
  creationPhase.value = 'generating'
  aiPhase.value = 'thinking'
  try {
    const res = await generateBot(p, {
      connections: cloud.connections.value.map((c) => ({ id: c.id, provider: c.providerId, accountId: c.accountId })),
      onPhase: (phase) => { aiPhase.value = phase },
      onText: () => { aiPhase.value = 'writing' }
    })
    creationPhase.value = 'validating'
    if (!res.spec) {
      genError.value = res.error ?? 'Generation failed'
      creationPhase.value = 'error'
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
      delivery: defaultDeliveriesFor(spec.processor)
    })
    visitedNodes.value = ['source', 'trigger', 'processor', 'out-notify']
    selectedNode.value = 'processor'
    prompt.value = ''
    creationPhase.value = 'done'
    setTimeout(() => { if (creationPhase.value === 'done') creationPhase.value = 'configuring' }, 1200)
  } catch (e) {
    // Platform mode out of credits: point to the top-up / upgrade path like the other
    // AI surfaces, instead of surfacing the raw "insufficient_credits" string.
    if (e instanceof InsufficientCreditsError) genError.value = t('bots.needCredits')
    else genError.value = e instanceof Error ? e.message : 'Generation failed'
    creationPhase.value = 'error'
  } finally {
    generating.value = false
    aiPhase.value = null
  }
}

async function saveBot() {
  if (saving.value) return
  const check = validateSpec(builderToSpec(builder))
  if (!check.ok) { saveError.value = check.error; return }
  saving.value = true
  saveError.value = ''
  creationPhase.value = 'saving'
  const payload = {
    title: builder.title || 'Untitled bot',
    spec: check.spec,
    schedule: builder.schedule,
    delivery: builder.delivery
  }
  try {
    if (builder.id) await store.update(builder.id, payload)
    else await store.create(payload)
    creationPhase.value = 'done'
    setTimeout(() => { if (creationPhase.value === 'done') creationPhase.value = 'configuring' }, 1000)
    newBot()
  } catch (e) {
    saveError.value = e instanceof Error ? e.message : 'Could not save'
    creationPhase.value = 'error'
  } finally {
    saving.value = false
  }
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

// --- cloud brokers (Tier 2) ---
const cloudError = ref('')
const pendingCloud = ref<Connection | null>(null)
const cloudConsentOpen = ref(false)

// Local broker connections not yet enabled for cloud (matched by venue + label).
const eligibleLocal = computed(() =>
  localConns.value.filter((l) => !cloud.connections.value.some((c) => c.providerId === l.venueId && c.label === l.label))
)

const cloudConsentVenue = computed(() => pendingCloud.value?.label || pendingCloud.value?.venueId || '')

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
const DELIVERY_ICON: Record<Delivery, string> = { notify: 'i-lucide-bell', bus: 'i-lucide-layout-dashboard' }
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
                <!-- Primary entry: describe with AI. Sits above the workflow so first
                     users see a clear, high-contrast prompt before the graph chrome. -->
                <div class="bots-ai-prompt relative flex flex-col gap-2.5 overflow-hidden rounded-xl border border-primary/35 bg-primary/5 p-3 shadow-sm">
                  <div class="pointer-events-none absolute -right-6 -top-8 size-28 rounded-full bg-primary/10 blur-2xl" aria-hidden="true" />
                  <div class="relative flex items-start gap-2.5">
                    <span class="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary ring-1 ring-primary/25">
                      <UIcon name="i-lucide-wand-sparkles" class="size-4" />
                    </span>
                    <div class="min-w-0 flex-1 text-left">
                      <p class="text-sm font-semibold text-highlighted">{{ $t('bots.describeTitle') }}</p>
                      <p class="mt-0.5 text-[11px] leading-snug text-muted">{{ $t('bots.describeHint') }}</p>
                    </div>
                  </div>
                  <UTextarea
                    v-model="prompt"
                    data-bots-ai-prompt
                    :rows="3"
                    autoresize
                    :maxrows="6"
                    size="md"
                    class="relative w-full"
                    :ui="{
                      base: 'bg-default text-[13px] leading-relaxed ring-1 ring-primary/25 focus-visible:ring-2 focus-visible:ring-primary/50'
                    }"
                    :placeholder="$t('bots.promptPlaceholder')"
                    :disabled="generating"
                    @keydown.meta.enter.prevent="generate"
                    @keydown.ctrl.enter.prevent="generate"
                  />
                  <div class="relative flex items-center gap-2">
                    <UButton
                      class="flex-1"
                      :label="generating ? $t('bots.generating') : $t('bots.generate')"
                      icon="i-lucide-wand-sparkles"
                      color="primary"
                      variant="solid"
                      size="sm"
                      :loading="generating"
                      :disabled="!prompt.trim()"
                      @click="generate"
                    />
                  </div>
                  <p v-if="genError" class="relative truncate text-[11px] text-error" :title="genError">{{ genError }}</p>
                </div>

                <!-- Workflow header + pop-out to the full-canvas overlay. -->
                <div class="flex items-center justify-between pt-1">
                  <span class="text-[11px] font-semibold uppercase tracking-wide text-dimmed">{{ $t('bots.workflow') }}</span>
                  <UButton :label="$t('bots.expand')" icon="i-lucide-maximize-2" color="neutral" variant="ghost" size="xs" @click="expanded = true" />
                </div>

                <!-- The visual workflow: source + trigger → bot → delivery. AI above
                     fills this graph; nodes stay editable by hand. -->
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

                <!-- Cloud brokers (Tier 2): stored credentials so a bot can watch a real account -->
                <div class="flex flex-col gap-1.5 rounded-lg border border-dashed border-default p-2">
                  <div class="flex items-center gap-1.5">
                    <UIcon name="i-lucide-landmark" class="size-3.5 text-muted" />
                    <span class="text-xs font-semibold text-highlighted">{{ $t('bots.cloudBrokers') }}</span>
                  </div>
                  <p class="text-[11px] text-muted">{{ $t('bots.cloudExplainer') }}</p>
                  <p v-if="cloudError" class="text-[11px] text-error">{{ cloudError }}</p>

                  <div v-for="cc in cloud.connections.value" :key="cc.id" class="flex items-center gap-2">
                    <UIcon name="i-lucide-circle-check" class="size-3 shrink-0 text-success" />
                    <span class="min-w-0 flex-1 truncate text-[11px] text-highlighted">{{ cc.label || cc.providerId }}</span>
                    <span class="shrink-0 text-[10px] text-dimmed">{{ cc.environment }}</span>
                    <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" square :aria-label="$t('bots.disconnect')" @click="disconnectCloud(cc.id)" />
                  </div>

                  <div v-for="lc in eligibleLocal" :key="lc.id" class="flex items-center gap-2">
                    <UIcon name="i-lucide-circle-dashed" class="size-3 shrink-0 text-muted" />
                    <span class="min-w-0 flex-1 truncate text-[11px] text-muted">{{ lc.label || lc.venueId }}</span>
                    <UButton :label="$t('bots.enableCloud')" color="primary" variant="subtle" size="xs" @click="enableForCloud(lc)" />
                  </div>

                  <p v-if="!cloud.connections.value.length && !eligibleLocal.length" class="text-[11px] text-dimmed">
                    {{ $t('bots.noEligible') }}
                  </p>
                </div>

                <div class="h-px bg-default" />

                <!-- List — a welcome card while no bots are saved yet (the graph above
                     is already the creation surface, so this reinforces where saved
                     bots will live rather than repeating the visual). -->
                <div v-if="loaded && bots.length === 0" class="flex flex-col items-center gap-2.5 px-3 py-6 text-center">
                  <span class="flex size-12 items-center justify-center rounded-2xl border border-dashed border-default text-dimmed">
                    <UIcon name="i-lucide-bot" class="size-6" />
                  </span>
                  <div class="flex flex-col gap-1">
                    <h3 class="text-sm font-semibold text-highlighted">{{ $t('bots.buildWelcome.title') }}</h3>
                    <p class="text-[12px] leading-snug text-muted">{{ $t('bots.buildWelcome.subtitle') }}</p>
                  </div>
                </div>

                <div
                  v-for="c in bots"
                  :key="c.id"
                  class="flex flex-col gap-1.5 rounded-lg border p-2"
                  :class="c.id === builder.id ? 'border-primary/50 bg-primary/5' : 'border-default'"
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
          :description="$t('bots.cloudConsent', { venue: cloudConsentVenue })"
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

