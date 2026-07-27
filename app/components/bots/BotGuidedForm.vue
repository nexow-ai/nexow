<script setup lang="ts">
// The guided bot editor — the friendly replacement for the node-picker + drawer
// flow. Only the essentials stay expanded (what kind of bot, what to watch);
// every other setting already has a working default, so those sections collapse
// into disclosures whose header chip reads the current value back — a new bot is
// deployable as-is. A live summary sentence at the top reads the whole bot back
// in words, and the sticky Deploy row keeps the primary CTA in reach. It owns no
// state: the working BotBuilder comes in as a prop and every edit goes back out
// as an event the panel applies — the same contract the old stage used, so the
// panel and the expanded modal both mount it against one shared draft.
import {
  OP_SYMBOL,
  PROCESSOR_KINDS,
  PROCESSOR_PARAMS,
  SCHEDULES,
  INTERVALS,
  isAccountProcessor,
  isWalletProcessor,
  shortWalletAddress,
  type BotBuilder,
  type ParamField
} from '~/bots/builder'
import { KEYLESS_PROVIDERS, KEYLESS_PROVIDER_IDS } from '~/bots/keylessProviders'
import { isCloudDbProvider } from '~/bots/dbProviders'
import {
  parseSinkTable,
  parseWebhookUrl,
  sinkTableDdl,
  WALLET_BOT_EVM_PROVIDERS,
  WALLET_BOT_PROVIDERS,
  type ProcessorKind,
  type Delivery
} from '~/bots/contract'
import { EVM_CHAINS } from '~/connections/providers/lib/evmWallet'
import { summarizeBuilder } from '~/bots/summary'
import type { CloudConnection } from '~/composables/bots/useBotConnections'
import BotSpecPreview from './BotSpecPreview.vue'

const props = withDefaults(defineProps<{
  builder: BotBuilder
  connections: CloudConnection[]
  saving: boolean
  saveError: string
  editing: boolean
  /** Roomy two-column layout for the full-canvas overlay. */
  expanded?: boolean
  /** Hide the "New" reset button (Mission Control's edit modal has no draft to reset). */
  allowNew?: boolean
}>(), { expanded: false, allowNew: true })

const emit = defineEmits<{
  patch: [patch: Partial<BotBuilder>]
  pickProcessor: [kind: ProcessorKind]
  toggleDelivery: [delivery: Delivery]
  /** A section needs a cloud connection the user doesn't have yet. */
  connect: [requires: 'account' | 'db']
  save: []
  newBot: []
}>()

const { t } = useI18n({ useScope: 'global' })

const isAccount = computed(() => isAccountProcessor(props.builder.processor))
const isWallet = computed(() => isWalletProcessor(props.builder.processor))

// Wallet sources: which venues can be watched (phantom has no tx feed, so the
// activity processor is EVM-only — mirroring validateSpec), plus the chain
// select for EVM venues.
const WALLET_LABEL: Record<string, string> = {
  metamask: 'MetaMask',
  coinbase_wallet: 'Coinbase Wallet',
  trust_wallet: 'Trust Wallet',
  ledger: 'Ledger',
  phantom: 'Phantom'
}
const walletItems = computed(() => {
  const ids = props.builder.processor === 'wallet-activity' ? WALLET_BOT_EVM_PROVIDERS : WALLET_BOT_PROVIDERS
  return ids.map((id) => ({ value: id as string, label: WALLET_LABEL[id] ?? id }))
})
const walletIsEvm = computed(() => props.builder.source.provider !== 'phantom')
const chainItems = [
  { value: 'all', label: 'All networks' },
  ...Object.values(EVM_CHAINS).map((c) => ({ value: c.id, label: c.label }))
]

function setSource(patch: Record<string, unknown>) {
  emit('patch', { source: { ...props.builder.source, ...patch } })
}
function setParam(key: string, val: unknown) {
  emit('patch', { params: { ...props.builder.params, [key]: val } })
}
function pickConnection(id: string) {
  const c = props.connections.find((x) => x.id === id)
  if (!c) return
  emit('patch', { source: { provider: c.providerId, connectionId: c.id, ...(c.accountId ? { account: c.accountId } : {}) } })
}

const procItems = computed(() => PROCESSOR_KINDS.map((k) => ({ value: k, label: t('bots.proc.' + k) })))
// Broker connections feed a bot (account source); database connections receive
// from it (db delivery). Both live in bot_connections, filtered by venue kind.
const accountConns = computed(() => props.connections.filter((c) => !isCloudDbProvider(c.providerId)))
const connItems = computed(() => accountConns.value.map((c) => ({ value: c.id, label: c.label || c.providerId })))
const scheduleItems = SCHEDULES.map((s) => ({ value: s, label: s }))

// Friendly select items: comparison ops and directions read as words, not symbols.
function paramItems(f: ParamField) {
  return (f.options ?? []).map((o) => ({
    value: o,
    label: f.key === 'op' ? t('bots.op.' + o) : f.key === 'direction' ? t('bots.dir.' + o) : o
  }))
}

// ── live summary: the whole bot, read back in one plain sentence ───────────────
const watchedName = computed(() => {
  if (isWallet.value) {
    const address = props.builder.source.address
    return address ? shortWalletAddress(address) : (WALLET_LABEL[props.builder.source.provider] ?? props.builder.source.provider)
  }
  if (!isAccount.value) return props.builder.source.symbol || '—'
  const c = accountConns.value.find((x) => x.id === props.builder.source.connectionId)
  return c?.label || props.builder.source.provider
})

const summary = computed(() => summarizeBuilder(props.builder, t, watchedName.value))

// ── delivery targets ──────────────────────────────────────────────────────────
const dbConns = computed(() => props.connections.filter((c) => isCloudDbProvider(c.providerId)))
const dbConnItems = computed(() => dbConns.value.map((c) => ({ value: c.id, label: c.label || c.providerId })))
const sinkConn = computed(() => dbConns.value.find((c) => c.id === props.builder.dbSink?.connectionId) ?? null)
const sinkTable = computed(() => props.builder.dbSink?.table ?? '')
// Only complain once they've typed something — an empty field isn't a mistake yet.
const tableInvalid = computed(() => sinkTable.value.trim() !== '' && !parseSinkTable(sinkTable.value))
const sinkReady = computed(() => !!sinkConn.value && !!parseSinkTable(sinkTable.value))
// The CREATE TABLE for the picked database — we never issue DDL, so hand them the
// exact shape the sink writes instead of making them infer it.
const ddl = computed(() => (sinkConn.value ? sinkTableDdl(sinkConn.value.providerId, sinkTable.value) : ''))
const copied = ref(false)

function setSink(patch: { connectionId?: string; table?: string }) {
  emit('patch', {
    dbSink: {
      connectionId: patch.connectionId ?? props.builder.dbSink?.connectionId ?? '',
      table: patch.table ?? props.builder.dbSink?.table ?? ''
    }
  })
}

async function copyDdl() {
  try {
    await navigator.clipboard.writeText(ddl.value)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1400)
  } catch { /* clipboard blocked — the snippet is on screen to select by hand */ }
}

// --- webhook target ---
const webhookUrl = computed(() => props.builder.webhookSink?.url ?? '')
// Only complain once they've typed something — an empty field isn't a mistake yet.
const webhookInvalid = computed(() => webhookUrl.value.trim() !== '' && !parseWebhookUrl(webhookUrl.value))
const webhookReady = computed(() => !!parseWebhookUrl(webhookUrl.value))
function setWebhook(url: string) {
  emit('patch', { webhookSink: { url } })
}

interface DeliveryOption {
  d: Delivery
  icon: string
  label: string
  desc: string
}
const deliveryOptions = computed<DeliveryOption[]>(() => [
  { d: 'notify', icon: 'i-lucide-bell', label: t('bots.node.outNotify'), desc: t('bots.form.notifyDesc') },
  { d: 'bus', icon: 'i-lucide-layout-dashboard', label: t('bots.node.outBus'), desc: t('bots.form.busDesc') },
  { d: 'webhook', icon: 'i-lucide-webhook', label: t('bots.node.outWebhook'), desc: t('bots.form.webhookDesc') },
  { d: 'db', icon: 'i-lucide-database', label: t('bots.node.outDb'), desc: t('bots.form.dbDesc') }
])

const isWired = (d: Delivery) => props.builder.delivery.includes(d)
// The last wired output can't be turned off — a bot must keep somewhere to send
// to — and the database/webhook outputs can't be turned ON before they have a
// destination (that would save a bot that drops every signal).
function switchDisabled(d: Delivery): boolean {
  if (isWired(d)) return props.builder.delivery.length === 1
  if (d === 'db') return !sinkReady.value
  if (d === 'webhook') return !webhookReady.value
  return false
}

// Show the database destination fields while the user is setting the output up,
// not only after it's wired (they need the fields to make it wireable at all).
const dbSetupOpen = ref(false)
const showDbSetup = computed(() => isWired('db') || dbSetupOpen.value)
const webhookSetupOpen = ref(false)
const showWebhookSetup = computed(() => isWired('webhook') || webhookSetupOpen.value || webhookUrl.value !== '')

// A fast digest into the inbox is a ping every few minutes — flag it before the
// user regrets their first bot.
const noisyInbox = computed(() =>
  props.builder.processor === 'digest'
  && props.builder.delivery.includes('notify')
  && ['5m', '15m'].includes(props.builder.schedule)
)

// --- live market context: what is this symbol doing right now? ---
const livePrice = ref<number | null>(null)
let priceTimer: ReturnType<typeof setTimeout> | null = null
async function fetchLivePrice() {
  // Unit tests and SSR must not hit the venue's public API.
  if (import.meta.env.MODE === 'test' || !import.meta.client) return
  if (isAccount.value) { livePrice.value = null; return }
  const { provider, symbol, interval } = props.builder.source
  const venue = KEYLESS_PROVIDERS[provider]
  if (!venue || !symbol) { livePrice.value = null; return }
  try {
    const candles = await venue.fetchHistory({ symbol, interval: interval ?? '1h', limit: 2 }, null)
    livePrice.value = candles[candles.length - 1]?.close ?? null
  } catch { livePrice.value = null }
}
watch(
  () => [props.builder.source.provider, props.builder.source.symbol, props.builder.source.interval, isAccount.value],
  () => {
    if (priceTimer) clearTimeout(priceTimer)
    priceTimer = setTimeout(() => { void fetchLivePrice() }, 500)
  },
  { immediate: true }
)
onUnmounted(() => { if (priceTimer) clearTimeout(priceTimer) })

/** A sensible alert level near the current price (rounded to a few sig figs). */
const roundedLive = computed(() => {
  const p = livePrice.value
  return p == null ? null : Number(p.toPrecision(p >= 100 ? 5 : 4))
})
// Seed the threshold level from the live price while it's still the meaningless
// default 0 — templates and user edits (any non-zero value) are never touched.
watch(livePrice, (p) => {
  if (p == null) return
  if (props.builder.processor === 'threshold' && Number(props.builder.params.value ?? 0) === 0) {
    setParam('value', roundedLive.value)
  }
})
const fmtPrice = (p: number) => p.toLocaleString('en-US', { maximumFractionDigits: p >= 1 ? 2 : 6 })

// ── optional sections: collapsed disclosures with the default read back ────────
// Everything past "what to watch" already has a working default, so those
// sections start closed; a chip in each header reads the current value back so
// nothing is hidden — just tucked away. Collapsed bodies stay in the DOM (the
// same 0fr grid trick the old Advanced drawer used).
const open = reactive({ condition: false, cadence: false, sendTo: false, advanced: false })

// A rejected save usually names a delivery destination (or a condition field);
// pop those sections open so the fix isn't behind a closed disclosure.
watch(() => props.saveError, (e) => {
  if (e) { open.sendTo = true; open.condition = true }
})

/** Terse readout of the condition params for the collapsed header chip. */
const conditionChip = computed(() => {
  const p = props.builder.params
  switch (props.builder.processor) {
    case 'threshold':
      return `${String(p.field ?? 'close')} ${OP_SYMBOL[String(p.op ?? 'gt')]} ${String(p.value ?? 0)}`
    case 'change':
      return `${String(p.pct ?? 5)}% ${t('bots.dir.' + String(p.direction ?? 'both'))}`
    case 'crossover':
      return `MA ${String(p.fast ?? 9)}/${String(p.slow ?? 21)}`
    case 'rsi':
      return `RSI(${String(p.period ?? 14)}) ${t('bots.dir.' + String(p.direction ?? 'below'))} ${String(p.level ?? 30)}`
    case 'volume-spike':
      return `${String(p.factor ?? 3)}× vol`
    case 'wallet-balance':
      return `±${String(p.pct ?? 5)}%`
    default:
      return t('bots.form.auto')
  }
})
const cadenceChip = computed(() => `${t('bots.every')} ${props.builder.schedule}`)
const DELIVERY_LABEL_KEY: Record<Delivery, string> = {
  notify: 'outNotify',
  bus: 'outBus',
  webhook: 'outWebhook',
  db: 'outDb'
}
const sendToChip = computed(() =>
  props.builder.delivery.map((d) => t('bots.node.' + DELIVERY_LABEL_KEY[d])).join(' + ')
)
</script>

<template>
  <div class="flex flex-col gap-3" data-bots-guided-form>
    <!-- The bot in one sentence — updates live as fields change. -->
    <div class="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2">
      <UIcon name="i-lucide-audio-lines" class="mt-0.5 size-3.5 shrink-0 text-primary" />
      <p class="min-w-0 text-[12px] leading-snug text-highlighted" data-bots-summary>{{ summary }}</p>
    </div>
    <!-- Every collapsed section below already holds a working default. -->
    <p class="px-0.5 text-[11px] leading-snug text-dimmed" data-bots-optional-hint>{{ t('bots.form.optionalHint') }}</p>

    <div :class="expanded ? 'grid grid-cols-1 gap-3 md:grid-cols-2' : 'flex flex-col gap-3'">
      <!-- What kind of bot -->
      <section class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <header class="flex items-center gap-1.5">
          <UIcon name="i-lucide-bot" class="size-3.5 text-primary" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.identity') }}</span>
        </header>
        <label class="flex flex-col gap-1">
          <span class="text-[11px] font-medium text-muted">{{ t('bots.field.title') }}</span>
          <UInput :model-value="builder.title" size="xs" :placeholder="t('bots.titlePlaceholder')" @update:model-value="emit('patch', { title: String($event) })" />
        </label>
        <label class="flex flex-col gap-1">
          <span class="text-[11px] font-medium text-muted">{{ t('bots.field.processor') }}</span>
          <USelect :model-value="builder.processor" :items="procItems" value-key="value" size="xs" @update:model-value="emit('pickProcessor', $event)" />
        </label>
        <p class="text-[11px] leading-snug text-dimmed">{{ t('bots.procDesc.' + builder.processor) }}</p>
      </section>

      <!-- What to watch -->
      <section class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <header class="flex items-center gap-1.5">
          <UIcon name="i-lucide-eye" class="size-3.5 text-primary" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.watch') }}</span>
        </header>
        <template v-if="isAccount">
          <template v-if="!accountConns.length">
            <p class="text-[11px] leading-snug text-dimmed">{{ t('bots.noConnections') }}</p>
            <UButton
              :label="t('bots.form.connectBroker')"
              icon="i-lucide-cloud-cog"
              color="primary"
              variant="subtle"
              size="xs"
              class="self-start"
              @click="emit('connect', 'account')"
            />
          </template>
          <label v-else class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.connection') }}</span>
            <USelect
              :model-value="builder.source.connectionId ?? ''"
              :items="connItems"
              value-key="value"
              size="xs"
              :placeholder="t('bots.field.connection')"
              @update:model-value="pickConnection($event)"
            />
          </label>
        </template>
        <template v-else-if="isWallet">
          <div class="grid grid-cols-2 gap-2">
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.wallet') }}</span>
              <USelect
                :model-value="builder.source.provider"
                :items="walletItems"
                value-key="value"
                size="xs"
                @update:model-value="setSource({ provider: $event })"
              />
            </label>
            <label v-if="walletIsEvm" class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.network') }}</span>
              <USelect
                :model-value="builder.source.chain ?? 'ethereum'"
                :items="chainItems"
                value-key="value"
                size="xs"
                @update:model-value="setSource({ chain: $event })"
              />
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.address') }}</span>
            <UInput
              :model-value="builder.source.address ?? ''"
              size="xs"
              :placeholder="walletIsEvm ? '0x…' : t('bots.field.addressSolana')"
              @update:model-value="setSource({ address: $event })"
            />
          </label>
          <p class="text-[10px] leading-4 text-dimmed">{{ t('bots.form.walletWatchOnly') }}</p>
        </template>
        <template v-else>
          <div class="grid grid-cols-2 gap-2">
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.provider') }}</span>
              <USelect :model-value="builder.source.provider" :items="[...KEYLESS_PROVIDER_IDS]" size="xs" @update:model-value="setSource({ provider: $event })" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.interval') }}</span>
              <USelect :model-value="builder.source.interval ?? '1h'" :items="[...INTERVALS]" size="xs" @update:model-value="setSource({ interval: $event })" />
            </label>
          </div>
          <label class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.symbol') }}</span>
            <UInput :model-value="builder.source.symbol ?? ''" size="xs" placeholder="BTCUSDT" @update:model-value="setSource({ symbol: $event })" />
          </label>
        </template>
      </section>

      <!-- When to fire — optional: params default sensibly, the chip reads them back -->
      <section class="rounded-lg border border-default">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-2.5 py-2 text-left"
          :aria-expanded="open.condition"
          data-bots-section="condition"
          @click="open.condition = !open.condition"
        >
          <UIcon name="i-lucide-zap" class="size-3.5 text-primary" />
          <span class="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.condition') }}</span>
          <span class="ml-auto flex min-w-0 items-center gap-1.5">
            <span class="truncate font-mono text-[10px] text-dimmed">{{ conditionChip }}</span>
            <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed transition-transform" :class="open.condition ? 'rotate-180' : ''" />
          </span>
        </button>
        <div class="adv" :class="{ 'adv--open': open.condition }">
          <div class="adv-inner">
            <div class="flex flex-col gap-2 px-2.5 pb-2.5">
              <p v-if="!PROCESSOR_PARAMS[builder.processor].length" class="text-[11px] leading-snug text-dimmed">
                {{ builder.processor === 'digest' ? t('bots.form.noConditionDigest')
                  : builder.processor === 'wallet-activity' ? t('bots.form.noConditionWalletActivity')
                  : t('bots.form.noConditionTrade') }}
              </p>
              <div v-else class="grid grid-cols-2 gap-2">
                <label v-for="f in PROCESSOR_PARAMS[builder.processor]" :key="f.key" class="flex flex-col gap-1">
                  <span class="text-[11px] font-medium text-muted">{{ t('bots.param.' + f.key) }}</span>
                  <USelect
                    v-if="f.type === 'select'"
                    :model-value="String(builder.params[f.key] ?? f.default)"
                    :items="paramItems(f)"
                    value-key="value"
                    size="xs"
                    @update:model-value="setParam(f.key, $event)"
                  />
                  <UInput
                    v-else
                    type="number"
                    :model-value="Number(builder.params[f.key] ?? f.default)"
                    :min="f.min"
                    size="xs"
                    @update:model-value="setParam(f.key, Number($event))"
                  />
                </label>
              </div>
              <!-- Live context: what the watched symbol is doing right now. -->
              <p v-if="livePrice != null && !isAccount" class="flex flex-wrap items-center gap-1.5 text-[11px] text-dimmed" data-bots-live-price>
                {{ t('bots.form.now', { symbol: builder.source.symbol ?? '' }) }}
                <span class="font-mono text-highlighted">{{ fmtPrice(livePrice) }}</span>
                <button
                  v-if="builder.processor === 'threshold'"
                  type="button"
                  class="rounded-full border border-default px-1.5 py-0.5 text-[10px] transition hover:border-primary/40 hover:text-primary"
                  @click="setParam('value', roundedLive)"
                >
                  {{ t('bots.form.useCurrent') }}
                </button>
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- How often to check — optional: the chip reads the cadence back -->
      <section class="rounded-lg border border-default">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-2.5 py-2 text-left"
          :aria-expanded="open.cadence"
          data-bots-section="cadence"
          @click="open.cadence = !open.cadence"
        >
          <UIcon name="i-lucide-timer" class="size-3.5 text-primary" />
          <span class="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.cadence') }}</span>
          <span class="ml-auto flex min-w-0 items-center gap-1.5">
            <span class="truncate font-mono text-[10px] text-dimmed">{{ cadenceChip }}</span>
            <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed transition-transform" :class="open.cadence ? 'rotate-180' : ''" />
          </span>
        </button>
        <div class="adv" :class="{ 'adv--open': open.cadence }">
          <div class="adv-inner">
            <div class="flex flex-col gap-2 px-2.5 pb-2.5">
              <!-- No fill in the roomy overlay: its half-width column would truncate labels. -->
              <UiSegmentedControl
                :model-value="builder.schedule"
                :items="scheduleItems"
                size="xs"
                :fill="!expanded"
                @update:model-value="emit('patch', { schedule: String($event) })"
              />
              <p class="text-[11px] leading-snug text-dimmed">{{ isAccount ? t('bots.eventHint') : t('bots.heartbeatHint') }}</p>
            </div>
          </div>
        </div>
      </section>

      <!-- Where alerts go — optional: defaults to the processor's natural target -->
      <section class="rounded-lg border border-default" :class="expanded ? 'md:col-span-2' : ''">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-2.5 py-2 text-left"
          :aria-expanded="open.sendTo"
          data-bots-section="sendTo"
          @click="open.sendTo = !open.sendTo"
        >
          <UIcon name="i-lucide-send" class="size-3.5 text-primary" />
          <span class="shrink-0 text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.sendTo') }}</span>
          <span class="ml-auto flex min-w-0 items-center gap-1.5">
            <span class="truncate font-mono text-[10px] text-dimmed">{{ sendToChip }}</span>
            <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed transition-transform" :class="open.sendTo ? 'rotate-180' : ''" />
          </span>
        </button>
        <div class="adv" :class="{ 'adv--open': open.sendTo }">
          <div class="adv-inner">
            <div class="flex flex-col gap-2 px-2.5 pb-2.5">
              <div v-for="o in deliveryOptions" :key="o.d" class="flex flex-col gap-2">
                <div
                  class="flex items-center gap-2.5 rounded-lg border px-2 py-1.5 transition"
                  :class="isWired(o.d) ? 'border-primary/40 bg-primary/5' : 'border-default'"
                >
                  <UIcon :name="o.icon" class="size-4 shrink-0" :class="isWired(o.d) ? 'text-primary' : 'text-muted'" />
                  <div class="min-w-0 flex-1">
                    <p class="text-[12px] font-medium" :class="isWired(o.d) ? 'text-highlighted' : 'text-muted'">{{ o.label }}</p>
                    <p class="truncate text-[10px] text-dimmed">{{ o.desc }}</p>
                  </div>
                  <USwitch
                    :model-value="isWired(o.d)"
                    size="xs"
                    :disabled="switchDisabled(o.d)"
                    :aria-label="o.label"
                    @update:model-value="emit('toggleDelivery', o.d)"
                  />
                </div>

                <!-- Webhook destination: the HTTPS endpoint each signal is POSTed to. -->
                <template v-if="o.d === 'webhook'">
                  <button
                    v-if="!showWebhookSetup"
                    type="button"
                    class="-mt-1 self-start pl-1 text-[11px] text-dimmed transition hover:text-primary"
                    @click="webhookSetupOpen = true"
                  >
                    {{ t('bots.form.webhookSetupCta') }}
                  </button>
                  <div v-else class="-mt-1 flex flex-col gap-1.5 rounded-lg border border-dashed border-default p-2">
                    <label class="flex flex-col gap-1">
                      <span class="text-[11px] font-medium text-muted">{{ t('bots.field.webhookUrl') }}</span>
                      <UInput
                        :model-value="webhookUrl"
                        size="xs"
                        type="url"
                        placeholder="https://discord.com/api/webhooks/…"
                        @update:model-value="setWebhook(String($event))"
                      />
                    </label>
                    <p v-if="webhookInvalid" class="text-[10px] text-error">{{ t('bots.webhookBadUrl') }}</p>
                    <p v-else class="text-[10px] leading-snug text-dimmed">{{ t('bots.form.webhookHint') }}</p>
                  </div>
                </template>

                <!-- Database destination: which connected database, and which table. -->
                <template v-if="o.d === 'db'">
                  <div v-if="!showDbSetup && !dbConns.length" class="-mt-1 pl-1">
                    <button type="button" class="text-[11px] text-dimmed underline-offset-2 transition hover:text-primary hover:underline" @click="emit('connect', 'db')">
                      {{ t('bots.dbNoConnections') }}
                    </button>
                  </div>
                  <button
                    v-else-if="!showDbSetup"
                    type="button"
                    class="-mt-1 self-start pl-1 text-[11px] text-dimmed transition hover:text-primary"
                    @click="dbSetupOpen = true"
                  >
                    {{ t('bots.form.dbSetupCta') }}
                  </button>
                  <div v-else class="-mt-1 flex flex-col gap-2 rounded-lg border border-dashed border-default p-2">
                    <p v-if="!dbConns.length" class="text-[11px] text-dimmed">{{ t('bots.dbNoConnections') }}</p>
                    <template v-else>
                      <div class="grid grid-cols-2 gap-2">
                        <label class="flex flex-col gap-1">
                          <span class="text-[11px] font-medium text-muted">{{ t('bots.field.database') }}</span>
                          <USelect
                            :model-value="builder.dbSink?.connectionId ?? ''"
                            :items="dbConnItems"
                            value-key="value"
                            size="xs"
                            :placeholder="t('bots.field.database')"
                            @update:model-value="setSink({ connectionId: String($event) })"
                          />
                        </label>
                        <label class="flex flex-col gap-1">
                          <span class="text-[11px] font-medium text-muted">{{ t('bots.field.table') }}</span>
                          <UInput :model-value="sinkTable" size="xs" placeholder="bot_signals" @update:model-value="setSink({ table: String($event) })" />
                        </label>
                      </div>
                      <p v-if="tableInvalid" class="text-[10px] text-error">{{ t('bots.dbBadTable') }}</p>
                      <p v-else-if="!isWired('db') && !sinkReady" class="text-[10px] text-dimmed">{{ t('bots.dbPickTarget') }}</p>
                      <div v-if="sinkConn" class="flex flex-col gap-1 rounded-md border border-dashed border-default p-1.5">
                        <div class="flex items-center justify-between gap-2">
                          <span class="text-[10px] font-medium text-muted">{{ t('bots.dbDdlHint') }}</span>
                          <UButton
                            :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
                            color="neutral"
                            variant="ghost"
                            size="xs"
                            square
                            :aria-label="t('bots.dbCopyDdl')"
                            @click="copyDdl"
                          />
                        </div>
                        <pre class="overflow-x-auto whitespace-pre text-[10px] leading-snug text-dimmed">{{ ddl }}</pre>
                      </div>
                    </template>
                  </div>
                </template>
              </div>
              <p v-if="noisyInbox" class="flex items-start gap-1.5 text-[11px] leading-snug text-warning" data-bots-noise-hint>
                <UIcon name="i-lucide-bell-ring" class="mt-0.5 size-3.5 shrink-0" />
                {{ t('bots.form.noiseHint') }}
              </p>
            </div>
          </div>
        </div>
      </section>

      <!-- Advanced (signal topic) -->
      <section class="rounded-lg border border-default" :class="expanded ? 'md:col-span-2' : ''">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-2.5 py-2 text-left"
          :aria-expanded="open.advanced"
          data-bots-advanced-toggle
          @click="open.advanced = !open.advanced"
        >
          <UIcon name="i-lucide-settings-2" class="size-3.5 text-muted" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-muted">{{ t('bots.form.advanced') }}</span>
          <UIcon name="i-lucide-chevron-down" class="ml-auto size-3.5 text-dimmed transition-transform" :class="open.advanced ? 'rotate-180' : ''" />
        </button>
        <div class="adv" :class="{ 'adv--open': open.advanced }">
          <div class="adv-inner">
            <div class="flex flex-col gap-2 px-2.5 pb-2.5">
              <label class="flex flex-col gap-1">
                <span class="text-[11px] font-medium text-muted">{{ t('bots.field.topic') }}</span>
                <UInput :model-value="builder.topic" size="xs" placeholder="alert" @update:model-value="emit('patch', { topic: String($event) })" />
              </label>
              <p class="text-[11px] leading-snug text-dimmed">{{ t('bots.form.topicHint') }}</p>
            </div>
          </div>
        </div>
      </section>
    </div>

    <!-- Try it against live data before deploying. -->
    <BotSpecPreview :builder="builder" />

    <!-- Deploy / reset — sticky so the primary CTA never scrolls out of reach. -->
    <div class="sticky bottom-0 z-10 flex flex-col gap-1.5 bg-default py-1.5">
      <p v-if="saveError" class="truncate text-xs text-error" :title="saveError">{{ saveError }}</p>
      <div class="flex items-center gap-2" :class="allowNew ? 'justify-between' : 'justify-end'">
        <UButton v-if="allowNew" :label="t('bots.newBot')" icon="i-lucide-file-plus-2" color="neutral" variant="ghost" size="xs" @click="emit('newBot')" />
        <UButton
          :label="editing ? t('bots.save') : t('bots.deploy')"
          :icon="editing ? 'i-lucide-check' : 'i-lucide-rocket'"
          color="primary"
          :variant="editing ? 'subtle' : 'solid'"
          size="xs"
          :loading="saving"
          @click="emit('save')"
        />
      </div>
    </div>
  </div>
</template>

<style scoped>
/* Jump-free disclosure reveal (0fr→1fr) — same recipe the old drawer used. */
.adv {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.28s ease;
}
.adv--open {
  grid-template-rows: 1fr;
}
.adv-inner {
  min-height: 0;
  overflow: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .adv { transition: none; }
}
</style>
