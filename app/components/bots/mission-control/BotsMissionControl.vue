<script setup lang="ts">
// The Bots "Mission Control" cockpit — a full-screen overlay launched from the
// docked Bots panel. It turns the fleet from a flat list into a living control
// room: a live KPI stat bar on top, the breathing constellation of bots center-left,
// a per-bot inspector on the right, and a live execution timeline across the bottom.
//
// Data: the fleet rows come from the shared useBots store; the run history + 24h
// counters come from useBotRuns, kept live by a Realtime bridge that starts on first
// open and persists for the session (stopped on sign-out / unmount). A single 1s
// ticker (only while open) advances the next-heartbeat countdown — never per-node
// timers. Rendered inside a fullscreen UiModal via the #content slot so the cockpit
// owns its whole layout; Escape still dismisses (UiModal's default).
import { deriveFleetStats } from '~/bots/fleetStats'
import { normalizeDeliveries } from '~/bots/contract'
// Explicit imports for the cockpit's own children so they resolve reliably in every
// environment (dev, prod, and mountSuspended tests), independent of Nuxt's
// path-prefixed auto-import naming for deeply-nested components.
import BotsStatBar from './BotsStatBar.vue'
import BotConstellation from './BotConstellation.vue'
import BotInspector from './BotInspector.vue'
import BotExecutionTimeline from './BotExecutionTimeline.vue'
import BotOutputNode from './BotOutputNode.vue'

// The output roadmap: Inbox, Widgets and Database run today (they light up when a
// bot routes a signal there); Telegram / Webhook are shown as coming-soon so the UI
// conveys the full "a bot can output anywhere" vision without over-claiming. The
// live keys match Delivery ('notify' | 'bus' | 'db') so a bot's deliveries pulse them.
const OUTPUTS = [
  { key: 'notify', icon: 'i-lucide-bell', labelKey: 'bots.mc.outputs.inbox', live: true },
  { key: 'bus', icon: 'i-lucide-layout-dashboard', labelKey: 'bots.mc.outputs.widgets', live: true },
  { key: 'db', icon: 'i-lucide-database', labelKey: 'bots.mc.outputs.database', live: true },
  { key: 'telegram', icon: 'i-lucide-send', labelKey: 'bots.mc.outputs.telegram', live: false },
  { key: 'webhook', icon: 'i-lucide-webhook', labelKey: 'bots.mc.outputs.webhook', live: false }
]

const { mcOpen } = useBotsMissionControl()
const auth = useAuth()
const { t } = useI18n({ useScope: 'global' })

const store = useBots()
const { bots, loaded } = store
const runsStore = useBotRuns()
const { runs, counts } = runsStore

// Shared "now" for the countdown, advanced once a second WHILE the cockpit is open.
const nowMs = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null
function startTicker() {
  if (ticker) return
  nowMs.value = Date.now()
  ticker = setInterval(() => { nowMs.value = Date.now() }, 1000)
}
function stopTicker() {
  if (ticker) { clearInterval(ticker); ticker = null }
}

const stats = computed(() => deriveFleetStats(bots.value, counts.value, nowMs.value))

// Selection: the cockpit owns which bot + run are focused. Handled explicitly (not
// via a watch) so selecting a timeline dot can set BOTH the run and its bot in one
// tick without a watcher racing to clear the run.
const selectedBotId = ref<string | null>(null)
const selectedRunId = ref<string | null>(null)
const selectedBot = computed(() => bots.value.find((b) => b.id === selectedBotId.value) ?? null)

function onSelectBot(id: string) { selectedBotId.value = id; selectedRunId.value = null }
function onSelectRun(runId: string, botId: string) { selectedBotId.value = botId; selectedRunId.value = runId }
function onBotDeleted(id: string) {
  if (selectedBotId.value === id) { selectedBotId.value = null; selectedRunId.value = null }
}

// Live "just ran" ripple: when a fresh run lands (the head of the shared list
// changes), flash that bot's node — and pulse the live outputs it delivers to — for a
// moment. The first observation is skipped so opening the cockpit doesn't ripple the
// whole loaded history.
const pinged = ref<Set<string>>(new Set())
const pulsedOutputs = ref<Set<string>>(new Set())
let lastTopRunId: string | null = null
const pingTimers = new Set<ReturnType<typeof setTimeout>>()

/** Add `key` to a transient set, removing it after `ms` (a one-shot flash). */
function flash(set: Ref<Set<string>>, key: string, ms: number) {
  set.value = new Set(set.value).add(key)
  const timer = setTimeout(() => {
    const next = new Set(set.value)
    next.delete(key)
    set.value = next
    pingTimers.delete(timer)
  }, ms)
  pingTimers.add(timer)
}

watch(() => runs.value[0]?.id, (id) => {
  if (!id) return
  const first = lastTopRunId === null
  lastTopRunId = id
  if (first) return
  const top = runs.value[0]
  if (top) ping(top.bot_id)
})

function ping(botId: string) {
  flash(pinged, botId, 1500)
  // Pulse the live outputs this bot delivers to (notify → Inbox, bus → Widgets).
  const bot = bots.value.find((b) => b.id === botId)
  if (bot) {
    for (const d of normalizeDeliveries(bot.delivery)) flash(pulsedOutputs, d, 1300)
  }
}

/** Refresh the fleet + run history and make sure the live bridge is running. */
function refresh() {
  // The claims id (`sub`) — useSupabaseUser().id is undefined and would bind the
  // run channel to `user_id=eq.undefined`.
  if (!auth.userId.value) return
  void store.load()
  void runsStore.load()
  runsStore.start(auth.userId.value)
}

// Open ⇒ hydrate + tick; close ⇒ stop ticking (keep the realtime channel for the
// session so reopening is instant and we don't churn the subscription).
watch(mcOpen, (open) => {
  if (open) { refresh(); startTicker() }
  else stopTicker()
}, { immediate: true })

// Tear down on unmount — which, since the host lives inside the Bots panel's
// authenticated branch, is exactly sign-out.
onBeforeUnmount(() => {
  stopTicker()
  runsStore.stop()
  pingTimers.forEach(clearTimeout)
  pingTimers.clear()
})

function close() { mcOpen.value = false }
</script>

<template>
  <UiModal v-model:open="mcOpen" fullscreen :close="false" :ui="{ content: 'bg-default' }">
    <template #content>
      <div v-if="auth.isAuthenticated.value" class="mc flex h-full w-full flex-col overflow-hidden bg-default">
        <!-- Header -->
        <header class="flex h-11 shrink-0 items-center gap-2.5 border-b border-default px-4">
          <span class="relative flex size-2.5">
            <span class="absolute inline-flex size-full animate-ping rounded-full bg-primary opacity-60" />
            <span class="relative inline-flex size-2.5 rounded-full bg-primary" />
          </span>
          <h2 class="text-sm font-semibold text-highlighted">{{ t('bots.mc.title') }}</h2>
          <span class="text-[11px] text-dimmed">{{ t('bots.mc.subtitle') }}</span>
          <div class="ml-auto flex items-center gap-1.5">
            <UKbd value="esc" size="sm" />
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="t('bots.mc.close')"
              @click="close"
            />
          </div>
        </header>

        <!-- Stat bar -->
        <div class="shrink-0 border-b border-default px-4 py-2.5">
          <BotsStatBar :stats="stats" />
        </div>

        <!-- Main: constellation (hero) + inspector -->
        <div class="grid min-h-0 flex-1" style="grid-template-columns: minmax(0, 1fr) 320px">
          <section class="constellation-area relative min-h-0 overflow-hidden">
            <div v-if="loaded && !bots.length" class="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
              <UIcon name="i-lucide-bot" class="size-10 text-dimmed" />
              <p class="max-w-xs text-sm text-muted">{{ t('bots.mc.empty.noBots') }}</p>
              <UButton :label="t('bots.mc.empty.cta')" icon="i-lucide-plus" color="primary" variant="subtle" size="sm" @click="close" />
            </div>
            <template v-else>
              <div class="flex h-full items-center justify-center p-6">
                <BotConstellation
                  :bots="bots"
                  :selected-id="selectedBotId"
                  :pinged="pinged"
                  @select="onSelectBot"
                />
              </div>

              <!-- Output roadmap rail — where bots send their signals. -->
              <div class="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 flex-col gap-2.5 lg:flex">
                <span class="mb-0.5 text-[10px] font-semibold uppercase tracking-wide text-dimmed">{{ t('bots.mc.inspector.outputs') }}</span>
                <BotOutputNode
                  v-for="o in OUTPUTS"
                  :key="o.key"
                  :icon="o.icon"
                  :label="t(o.labelKey)"
                  :live="o.live"
                  :pulsing="pulsedOutputs.has(o.key)"
                />
              </div>
            </template>
          </section>

          <aside class="inspector-area min-h-0 border-l border-default">
            <BotInspector
              :bot="selectedBot"
              v-model:selected-run-id="selectedRunId"
              @deleted="onBotDeleted"
            />
          </aside>
        </div>

        <!-- Execution timeline -->
        <div class="h-32 shrink-0 border-t border-default px-4 py-2">
          <BotExecutionTimeline
            :runs="runs"
            :now-ms="nowMs"
            :selected-run-id="selectedRunId"
            @select="onSelectRun"
          />
        </div>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
/* Subtle cockpit vignette — theme-aware (reads the primary accent), never a hard
   black, so it works in light + dark. */
.mc {
  background-image: radial-gradient(120% 80% at 50% -10%, color-mix(in oklch, var(--ui-primary) 8%, transparent), transparent 60%);
}
.constellation-area {
  background-image: radial-gradient(90% 90% at 50% 45%, color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent), transparent 70%);
}
</style>
