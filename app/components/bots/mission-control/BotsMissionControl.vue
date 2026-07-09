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
// Explicit imports for the cockpit's own children so they resolve reliably in every
// environment (dev, prod, and mountSuspended tests), independent of Nuxt's
// path-prefixed auto-import naming for deeply-nested components.
import BotsStatBar from './BotsStatBar.vue'
import BotConstellation from './BotConstellation.vue'
import BotInspector from './BotInspector.vue'
import BotExecutionTimeline from './BotExecutionTimeline.vue'

const { mcOpen } = useBotsMissionControl()
const auth = useAuth()
const user = useSupabaseUser()
const { t } = useI18n()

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
// changes), flash that bot's node for a moment. The first observation is skipped so
// opening the cockpit doesn't ripple the whole loaded history.
const pinged = ref<Set<string>>(new Set())
let lastTopRunId: string | null = null
const pingTimers = new Set<ReturnType<typeof setTimeout>>()
watch(() => runs.value[0]?.id, (id) => {
  if (!id) return
  const first = lastTopRunId === null
  lastTopRunId = id
  if (first) return
  const top = runs.value[0]
  if (top) ping(top.bot_id)
})
function ping(botId: string) {
  pinged.value = new Set(pinged.value).add(botId)
  const timer = setTimeout(() => {
    const next = new Set(pinged.value)
    next.delete(botId)
    pinged.value = next
    pingTimers.delete(timer)
  }, 1500)
  pingTimers.add(timer)
}

/** Refresh the fleet + run history and make sure the live bridge is running. */
function refresh() {
  if (!user.value) return
  void store.load()
  void runsStore.load()
  runsStore.start(user.value.id)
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
            <UKbd value="esc" />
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
            <div v-if="loaded && !bots.length" class="flex h-full items-center justify-center p-6 text-center">
              <p class="max-w-xs text-sm text-muted">{{ t('bots.mc.empty.noBots') }}</p>
            </div>
            <div v-else class="flex h-full items-center justify-center p-6">
              <BotConstellation
                :bots="bots"
                :selected-id="selectedBotId"
                :pinged="pinged"
                @select="onSelectBot"
              />
            </div>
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
