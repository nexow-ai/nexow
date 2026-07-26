<script setup lang="ts">
// Config drawer for the hub node the user selected. Collapses to zero height when
// nothing is selected (0fr→1fr, the jump-free reveal used across the app). Each node
// edits a slice of the working BotBuilder and emits a patch the panel applies:
//   source → provider/symbol/interval (candles) or a stored cloud connection (account)
//   trigger → heartbeat cadence
//   processor → kind + params + signal topic + title
//   outputs → pick the delivery target(s): Inbox / Widgets, plus Database, which
//     also needs a destination (a stored cloud database connection + a table).
import {
  HUB_LAYOUT,
  PROCESSOR_KINDS,
  PROCESSOR_PARAMS,
  OP_SYMBOL,
  SCHEDULES,
  INTERVALS,
  isAccountProcessor,
  deliveryForNode,
  type BotBuilder,
  type BotNodeId,
  type ParamField
} from '~/bots/builder'
import { KEYLESS_PROVIDER_IDS } from '~/bots/keylessProviders'
import { isCloudDbProvider } from '~/bots/dbProviders'
import { parseSinkTable, sinkTableDdl, type ProcessorKind, type Delivery } from '~/bots/contract'
import type { CloudConnection } from '~/composables/bots/useBotConnections'

const props = defineProps<{
  builder: BotBuilder
  node: BotNodeId | null
  connections: CloudConnection[]
}>()

const emit = defineEmits<{
  patch: [patch: Partial<BotBuilder>]
  pickProcessor: [kind: ProcessorKind]
  toggleDelivery: [delivery: Delivery]
  close: []
}>()

const { t } = useI18n({ useScope: 'global' })

const NODE_LABEL_KEY: Record<BotNodeId, string> = {
  'source': 'source',
  'trigger': 'trigger',
  'processor': 'processor',
  'out-notify': 'outNotify',
  'out-bus': 'outBus',
  'out-db': 'outDb'
}

const nodeDef = computed(() => HUB_LAYOUT.find((n) => n.id === props.node) ?? null)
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
// Broker connections feed a bot (account source); database connections receive from
// it (db delivery). Both live in bot_connections, so each picker filters by venue.
const accountConns = computed(() => props.connections.filter((c) => !isCloudDbProvider(c.providerId)))
const connItems = computed(() => accountConns.value.map((c) => ({ value: c.id, label: c.label || c.providerId })))
function paramItems(f: ParamField) {
  return (f.options ?? []).map((o) => ({ value: o, label: f.key === 'op' ? (OP_SYMBOL[o] ?? o) : o }))
}

const activeDelivery = computed(() => (props.node ? deliveryForNode(props.node) : null))
const isActiveOutput = computed(() => activeDelivery.value !== null && props.builder.delivery.includes(activeDelivery.value))
// The last wired output can't be turned off — a bot must keep somewhere to send to.
const isOnlyOutput = computed(() => isActiveOutput.value && props.builder.delivery.length === 1)

// --- database sink ---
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

// Turning the database output ON before it has a destination would save a bot that
// drops every signal, so hold the switch until it's addressable. Turning it OFF is
// always allowed.
const outputDisabled = computed(() =>
  isOnlyOutput.value || (props.node === 'out-db' && !isActiveOutput.value && !sinkReady.value)
)
</script>

<template>
  <div class="drawer" :class="{ 'drawer--open': node }">
    <div class="drawer-inner">
      <div v-if="node && nodeDef" class="flex flex-col gap-2.5 border-t border-default px-3 py-2.5">
        <!-- Header -->
        <div class="flex items-start gap-2">
          <span class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border border-default text-muted">
            <UIcon :name="nodeDef.icon" class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold text-highlighted">{{ t('bots.node.' + NODE_LABEL_KEY[node]) }}</p>
            <p v-if="node === 'processor'" class="text-[11px] leading-snug text-muted">{{ t('bots.procDesc.' + builder.processor) }}</p>
          </div>
          <UButton icon="i-lucide-x" color="neutral" variant="ghost" size="xs" square :aria-label="t('bots.close')" @click="emit('close')" />
        </div>

        <!-- SOURCE -->
        <template v-if="node === 'source'">
          <template v-if="isAccount">
            <p v-if="!accountConns.length" class="text-[11px] text-dimmed">{{ t('bots.noConnections') }}</p>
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
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.provider') }}</span>
              <USelect :model-value="builder.source.provider" :items="[...KEYLESS_PROVIDER_IDS]" size="xs" @update:model-value="setSource({ provider: $event })" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.symbol') }}</span>
              <UInput :model-value="builder.source.symbol ?? ''" size="xs" placeholder="BTCUSDT" @update:model-value="setSource({ symbol: $event })" />
            </label>
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('bots.field.interval') }}</span>
              <USelect :model-value="builder.source.interval ?? '1h'" :items="[...INTERVALS]" size="xs" @update:model-value="setSource({ interval: $event })" />
            </label>
          </template>
        </template>

        <!-- TRIGGER -->
        <template v-else-if="node === 'trigger'">
          <label class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.schedule') }}</span>
            <USelect :model-value="builder.schedule" :items="[...SCHEDULES]" size="xs" @update:model-value="emit('patch', { schedule: $event })" />
          </label>
          <p class="text-[11px] text-dimmed">{{ isAccount ? t('bots.eventHint') : t('bots.heartbeatHint') }}</p>
        </template>

        <!-- PROCESSOR -->
        <template v-else-if="node === 'processor'">
          <label class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.processor') }}</span>
            <USelect :model-value="builder.processor" :items="procItems" value-key="value" size="xs" @update:model-value="emit('pickProcessor', $event)" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.title') }}</span>
            <UInput :model-value="builder.title" size="xs" :placeholder="t('bots.titlePlaceholder')" @update:model-value="emit('patch', { title: String($event) })" />
          </label>
          <label class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('bots.field.topic') }}</span>
            <UInput :model-value="builder.topic" size="xs" placeholder="alert" @update:model-value="emit('patch', { topic: String($event) })" />
          </label>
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
        </template>

        <!-- OUTPUTS -->
        <template v-else>
          <p class="text-[11px] text-muted">
            {{ node === 'out-db' ? t('bots.deliveryDb') : node === 'out-bus' ? t('bots.deliveryBus') : t('bots.deliveryNotify') }}
          </p>

          <!-- The database output also needs a destination: which connected
               database, and which table in it. -->
          <template v-if="node === 'out-db'">
            <p v-if="!dbConns.length" class="text-[11px] text-dimmed">{{ t('bots.dbNoConnections') }}</p>
            <template v-else>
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
                <UInput
                  :model-value="sinkTable"
                  size="xs"
                  placeholder="bot_signals"
                  @update:model-value="setSink({ table: String($event) })"
                />
              </label>
              <p v-if="tableInvalid" class="text-[10px] text-error">{{ t('bots.dbBadTable') }}</p>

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
          </template>

          <div class="flex items-center justify-between gap-2">
            <span class="flex items-center gap-1.5 text-[11px] font-medium" :class="isActiveOutput ? 'text-primary' : 'text-muted'">
              <UIcon :name="isActiveOutput ? 'i-lucide-plug-zap' : 'i-lucide-unplug'" class="size-3.5" />
              {{ isActiveOutput ? t('bots.deliveringHere') : t('bots.notDelivering') }}
            </span>
            <USwitch
              :model-value="isActiveOutput"
              size="xs"
              :disabled="outputDisabled"
              @update:model-value="activeDelivery && emit('toggleDelivery', activeDelivery)"
            />
          </div>
          <p v-if="isOnlyOutput" class="text-[10px] text-dimmed">{{ t('bots.minOneOutput') }}</p>
          <p v-else-if="node === 'out-db' && !isActiveOutput && dbConns.length && !sinkReady" class="text-[10px] text-dimmed">
            {{ t('bots.dbPickTarget') }}
          </p>
        </template>
      </div>
    </div>
  </div>
</template>

<style scoped>
.drawer {
  display: grid;
  grid-template-rows: 0fr;
  transition: grid-template-rows 0.28s ease;
}
.drawer--open {
  grid-template-rows: 1fr;
}
.drawer-inner {
  min-height: 0;
  overflow: hidden;
}
@media (prefers-reduced-motion: reduce) {
  .drawer { transition: none; }
}
</style>
