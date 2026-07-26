<script setup lang="ts">
// The guided bot editor — the friendly replacement for the node-picker + drawer
// flow. Everything is visible at once in plain language: what to watch, when to
// fire, how often to check, and where alerts go. A live summary sentence at the
// top reads the whole bot back in words, and the only jargon (the signal topic)
// hides behind an Advanced disclosure. It owns no state: the working BotBuilder
// comes in as a prop and every edit goes back out as an event the panel applies —
// the same contract the old stage used, so the panel and the expanded modal both
// mount it against one shared draft.
import {
  PROCESSOR_KINDS,
  PROCESSOR_PARAMS,
  SCHEDULES,
  INTERVALS,
  isAccountProcessor,
  type BotBuilder,
  type ParamField
} from '~/bots/builder'
import { KEYLESS_PROVIDER_IDS } from '~/bots/keylessProviders'
import { isCloudDbProvider } from '~/bots/dbProviders'
import { parseSinkTable, sinkTableDdl, type ProcessorKind, type Delivery } from '~/bots/contract'
import type { CloudConnection } from '~/composables/bots/useBotConnections'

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
  if (!isAccount.value) return props.builder.source.symbol || '—'
  const c = accountConns.value.find((x) => x.id === props.builder.source.connectionId)
  return c?.label || props.builder.source.provider
})

const summaryAction = computed(() => {
  const b = props.builder
  const p = b.params
  const symbol = watchedName.value
  switch (b.processor) {
    case 'threshold':
      return t('bots.summary.threshold', { symbol, field: String(p.field ?? 'close'), op: t('bots.op.' + String(p.op ?? 'gt')), value: String(p.value ?? 0) })
    case 'change':
      return t('bots.summary.change', { symbol, direction: t('bots.dir.' + String(p.direction ?? 'both')), pct: String(p.pct ?? 0), lookback: String(p.lookback ?? 0) })
    case 'crossover':
      return t('bots.summary.crossover', { symbol, fast: String(p.fast ?? 9), slow: String(p.slow ?? 21) })
    case 'digest':
      return t('bots.summary.digest', { symbol })
    case 'new-trade':
      return t('bots.summary.newTrade', { name: symbol })
  }
  return ''
})

const summaryTargets = computed(() => {
  const label: Record<Delivery, string> = {
    notify: t('bots.node.outNotify'),
    bus: t('bots.node.outBus'),
    db: t('bots.node.outDb')
  }
  return props.builder.delivery.map((d) => label[d]).join(' + ')
})

const summary = computed(() =>
  t('bots.summary.frame', { schedule: props.builder.schedule, action: summaryAction.value, targets: summaryTargets.value })
)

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

interface DeliveryOption {
  d: Delivery
  icon: string
  label: string
  desc: string
}
const deliveryOptions = computed<DeliveryOption[]>(() => [
  { d: 'notify', icon: 'i-lucide-bell', label: t('bots.node.outNotify'), desc: t('bots.form.notifyDesc') },
  { d: 'bus', icon: 'i-lucide-layout-dashboard', label: t('bots.node.outBus'), desc: t('bots.form.busDesc') },
  { d: 'db', icon: 'i-lucide-database', label: t('bots.node.outDb'), desc: t('bots.form.dbDesc') }
])

const isWired = (d: Delivery) => props.builder.delivery.includes(d)
// The last wired output can't be turned off — a bot must keep somewhere to send
// to — and the database output can't be turned ON before it has a destination
// (that would save a bot that drops every signal).
function switchDisabled(d: Delivery): boolean {
  if (isWired(d)) return props.builder.delivery.length === 1
  return d === 'db' && !sinkReady.value
}

// Show the database destination fields while the user is setting the output up,
// not only after it's wired (they need the fields to make it wireable at all).
const dbSetupOpen = ref(false)
const showDbSetup = computed(() => isWired('db') || dbSetupOpen.value)

// ── advanced disclosure (signal topic — the only jargon left) ─────────────────
const advancedOpen = ref(false)
</script>

<template>
  <div class="flex flex-col gap-3" data-bots-guided-form>
    <!-- The bot in one sentence — updates live as fields change. -->
    <div class="flex items-start gap-2 rounded-lg border border-primary/25 bg-primary/5 px-2.5 py-2">
      <UIcon name="i-lucide-audio-lines" class="mt-0.5 size-3.5 shrink-0 text-primary" />
      <p class="min-w-0 text-[12px] leading-snug text-highlighted" data-bots-summary>{{ summary }}</p>
    </div>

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

      <!-- When to fire -->
      <section class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <header class="flex items-center gap-1.5">
          <UIcon name="i-lucide-zap" class="size-3.5 text-primary" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.condition') }}</span>
        </header>
        <p v-if="!PROCESSOR_PARAMS[builder.processor].length" class="text-[11px] leading-snug text-dimmed">
          {{ builder.processor === 'digest' ? t('bots.form.noConditionDigest') : t('bots.form.noConditionTrade') }}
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
      </section>

      <!-- How often to check -->
      <section class="flex flex-col gap-2 rounded-lg border border-default p-2.5">
        <header class="flex items-center gap-1.5">
          <UIcon name="i-lucide-timer" class="size-3.5 text-primary" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.cadence') }}</span>
        </header>
        <UiSegmentedControl
          :model-value="builder.schedule"
          :items="scheduleItems"
          size="xs"
          fill
          @update:model-value="emit('patch', { schedule: String($event) })"
        />
        <p class="text-[11px] leading-snug text-dimmed">{{ isAccount ? t('bots.eventHint') : t('bots.heartbeatHint') }}</p>
      </section>

      <!-- Where alerts go -->
      <section class="flex flex-col gap-2 rounded-lg border border-default p-2.5" :class="expanded ? 'md:col-span-2' : ''">
        <header class="flex items-center gap-1.5">
          <UIcon name="i-lucide-send" class="size-3.5 text-primary" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.form.sendTo') }}</span>
        </header>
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
      </section>

      <!-- Advanced (signal topic) -->
      <section class="rounded-lg border border-default" :class="expanded ? 'md:col-span-2' : ''">
        <button
          type="button"
          class="flex w-full items-center gap-1.5 px-2.5 py-2 text-left"
          :aria-expanded="advancedOpen"
          data-bots-advanced-toggle
          @click="advancedOpen = !advancedOpen"
        >
          <UIcon name="i-lucide-settings-2" class="size-3.5 text-muted" />
          <span class="text-[11px] font-semibold uppercase tracking-wide text-muted">{{ t('bots.form.advanced') }}</span>
          <UIcon name="i-lucide-chevron-down" class="ml-auto size-3.5 text-dimmed transition-transform" :class="advancedOpen ? 'rotate-180' : ''" />
        </button>
        <div class="adv" :class="{ 'adv--open': advancedOpen }">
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

    <!-- Save / reset -->
    <div class="flex flex-col gap-1.5">
      <p v-if="saveError" class="truncate text-xs text-error" :title="saveError">{{ saveError }}</p>
      <div class="flex items-center gap-2" :class="allowNew ? 'justify-between' : 'justify-end'">
        <UButton v-if="allowNew" :label="t('bots.newBot')" icon="i-lucide-file-plus-2" color="neutral" variant="ghost" size="xs" @click="emit('newBot')" />
        <UButton
          :label="editing ? t('bots.save') : t('bots.create')"
          :icon="editing ? 'i-lucide-check' : 'i-lucide-rocket'"
          color="primary"
          variant="subtle"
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
