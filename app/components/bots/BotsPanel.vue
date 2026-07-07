<script setup lang="ts">
// The Bots side panel — a top-level panel (after Library) that graduated from an
// Account tab. Gated to authenticated users: the header strip only surfaces the
// button when logged in, and this panel force-closes on logout. Two sub-views:
//   - Inbox:  received alerts (notify-delivery signals) — the "where do I get it".
//   - Manage: create from a prompt, then a list of bots (run / enable / delete).
// A bot's DELIVERY decides where its signals go: notify → this inbox, bus →
// widgets. Condition processors default to notify; digests to bus. Narrow (320px)
// panel, so the layout stays vertical and terse.
import { generateBot } from '~/composables/ai-codegen/useBotAI'
import { defaultDeliveryFor, type BotSpec, type Delivery } from '~/bots/contract'
import { isCloudAccountProvider } from '~/bots/accountProviders'
import type { RunResult, BotRow } from '~/composables/bots/useBots'
import { listConnections } from '~/connectors/connectorDb'
import type { Connection } from '~/connectors/connectionTypes'

const auth = useAuth()
const { t } = useI18n()
const { botsOpen } = useBotsPanel()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const store = useBots()
const { bots, loaded } = store
const inbox = useBotInbox()
const cloud = useBotConnections()

// Local connections eligible to be enabled for cloud (Tier-2 broker venues).
const localConns = ref<Connection[]>([])

const view = ref<'inbox' | 'manage'>('inbox')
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
// The panel is authenticated-only: if the session ends while it's open, close it
// (the strip button is already hidden by then).
watch(auth.isAuthenticated, (v) => { if (!v) botsOpen.value = false })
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
  { value: 'manage', label: t('bots.tabManage'), icon: 'i-lucide-bot' }
])

const deliveryItems = computed(() => [
  { value: 'notify', label: t('bots.deliveryNotify') },
  { value: 'bus', label: t('bots.deliveryBus') }
])

const SCHEDULES = ['5m', '15m', '1h', '4h', '1d']

// --- create flow ---
const prompt = ref('')
const generating = ref(false)
const genError = ref('')
const draft = ref<{ spec: BotSpec; title: string; schedule: string; delivery: Delivery } | null>(null)
const creating = ref(false)

function specSummary(spec: BotSpec): string {
  if (spec.source.connectionId) return `${spec.processor} · ${spec.source.provider} account`
  return `${spec.processor} · ${spec.source.provider} ${spec.source.symbol} ${spec.source.interval}`
}

async function generate() {
  const p = prompt.value.trim()
  if (!p || generating.value) return
  generating.value = true
  genError.value = ''
  draft.value = null
  try {
    const res = await generateBot(p, {
      connections: cloud.connections.value.map((c) => ({ id: c.id, provider: c.providerId, accountId: c.accountId }))
    })
    if (!res.spec) { genError.value = res.error ?? 'Generation failed'; return }
    draft.value = {
      spec: res.spec,
      title: p.length <= 48 ? p : `${res.spec.processor} · ${res.spec.source.symbol ?? res.spec.source.provider}`,
      schedule: '15m',
      delivery: defaultDeliveryFor(res.spec.processor)
    }
  } catch (e) {
    genError.value = e instanceof Error ? e.message : 'Generation failed'
  } finally {
    generating.value = false
  }
}

async function createFromDraft() {
  if (!draft.value || creating.value) return
  creating.value = true
  try {
    await store.create(draft.value)
    draft.value = null
    prompt.value = ''
  } catch (e) {
    genError.value = e instanceof Error ? e.message : 'Could not create'
  } finally {
    creating.value = false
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

// Local broker connections not yet enabled for cloud (matched by venue + label).
const eligibleLocal = computed(() =>
  localConns.value.filter((l) => !cloud.connections.value.some((c) => c.providerId === l.venueId && c.label === l.label))
)

async function enableForCloud(c: Connection) {
  cloudError.value = ''
  const ok = window.confirm(t('bots.cloudConsent', { venue: c.label || c.venueId }))
  if (!ok) return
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
  }
}
async function disconnectCloud(id: string) {
  try { await cloud.remove(id) } catch { /* refetch surfaces state */ }
}

const rowSummary = (c: BotRow) => specSummary(c.spec as unknown as BotSpec)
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
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      botsOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: botsOpen ? widthFor('bots') + 'px' : '0px' }"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'bots'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('bots') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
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

      <!-- Signed out (defensive — the strip button is hidden while logged out). -->
      <div v-if="!auth.isAuthenticated.value" class="flex flex-1 flex-col items-center justify-center gap-2 px-3 py-8 text-center">
        <UIcon name="i-lucide-bot" class="size-6 text-muted" />
        <p class="text-sm text-muted">{{ $t('bots.signInNudge') }}</p>
      </div>

      <template v-else>
        <!-- Sub-view toggle -->
        <div class="shrink-0 border-b border-default px-3 py-1.5">
          <div class="flex items-center gap-2">
            <UiSegmentedControl :model-value="view" :items="viewItems" class="flex-1" @update:model-value="view = $event as typeof view" />
            <UBadge v-if="inbox.unread.value > 0" :label="String(inbox.unread.value)" color="primary" variant="solid" size="sm" />
          </div>
        </div>

        <div class="min-h-0 flex-1 overflow-y-auto p-2">
          <div class="flex flex-col gap-3">
            <!-- ============ INBOX ============ -->
            <template v-if="view === 'inbox'">
              <div v-if="inbox.loaded.value && inbox.signals.value.length === 0" class="px-3 py-8 text-center text-sm text-muted">
                {{ $t('bots.inboxEmpty') }}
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

            <!-- ============ MANAGE ============ -->
            <template v-else>
              <div class="flex flex-col gap-2">
                <UTextarea
                  v-model="prompt"
                  :rows="2"
                  :placeholder="$t('bots.promptPlaceholder')"
                  :disabled="generating"
                  autoresize
                />
                <div class="flex items-center justify-between gap-2">
                  <p v-if="genError" class="min-w-0 truncate text-xs text-error" :title="genError">{{ genError }}</p>
                  <span v-else />
                  <UButton
                    :label="generating ? $t('bots.generating') : $t('bots.generate')"
                    icon="i-lucide-sparkles"
                    color="primary"
                    variant="solid"
                    size="xs"
                    :loading="generating"
                    :disabled="!prompt.trim()"
                    @click="generate"
                  />
                </div>

                <!-- Draft preview -->
                <div v-if="draft" class="flex flex-col gap-2 rounded-lg border border-default bg-elevated/40 p-2">
                  <UInput v-model="draft.title" size="xs" :placeholder="$t('bots.titlePlaceholder')" />
                  <p class="font-mono text-[11px] text-muted">{{ specSummary(draft.spec) }}</p>
                  <div class="flex items-center gap-2">
                    <span class="w-16 shrink-0 text-xs text-muted">{{ $t('bots.schedule') }}</span>
                    <USelect v-model="draft.schedule" :items="SCHEDULES" size="xs" class="flex-1" />
                  </div>
                  <div class="flex items-center gap-2">
                    <span class="w-16 shrink-0 text-xs text-muted">{{ $t('bots.delivery') }}</span>
                    <USelect v-model="draft.delivery" :items="deliveryItems" value-key="value" size="xs" class="flex-1" />
                  </div>
                  <div class="flex items-center justify-end gap-1">
                    <UButton :label="$t('bots.discard')" color="neutral" variant="ghost" size="xs" @click="draft = null" />
                    <UButton :label="$t('bots.create')" icon="i-lucide-check" color="primary" variant="subtle" size="xs" :loading="creating" @click="createFromDraft" />
                  </div>
                </div>
              </div>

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

              <!-- List -->
              <div v-if="loaded && bots.length === 0" class="px-3 py-6 text-center text-sm text-muted">
                {{ $t('bots.empty') }}
              </div>

              <div v-for="c in bots" :key="c.id" class="flex flex-col gap-1.5 rounded-lg border border-default p-2">
                <div class="flex items-start justify-between gap-2">
                  <div class="min-w-0">
                    <p class="truncate text-sm font-medium text-highlighted">{{ c.title }}</p>
                    <p class="truncate font-mono text-[11px] text-muted">{{ rowSummary(c) }}</p>
                  </div>
                  <USwitch :model-value="c.enabled" size="xs" @update:model-value="toggle(c)" />
                </div>

                <div class="flex items-center gap-1.5 text-[11px] text-muted">
                  <UBadge :color="statusColor(c.last_status)" variant="subtle" size="sm">
                    {{ c.last_status ?? $t('bots.neverRun') }}
                  </UBadge>
                  <span class="shrink-0">{{ $t('bots.every') }} {{ c.schedule }}</span>
                  <UIcon
                    :name="c.delivery === 'bus' ? 'i-lucide-layout-dashboard' : 'i-lucide-bell'"
                    class="size-3 shrink-0"
                    :title="c.delivery === 'bus' ? $t('bots.deliveryBus') : $t('bots.deliveryNotify')"
                  />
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
    </div>
  </aside>
</template>
