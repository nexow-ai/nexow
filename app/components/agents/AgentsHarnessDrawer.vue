<script setup lang="ts">
// Config drawer for the harness the user selected on the radial. Collapses to zero
// height when nothing is selected (grid-template-rows 0fr→1fr, the same jump-free
// reveal as PlansTab). The enable switch is what lights the node's ring + connector
// line back on the orbit; the per-harness fields below it are merged into the
// harness's HarnessConfig. Persistence lives in the parent (it owns useAgents) —
// this only emits the patch.
//
// Tools are STRUCTURED grants (normalizeToolGrants absorbs legacy free-text
// records), and Memory shows the agent's real persistent memory (useAgentMemory)
// next to its namespace note.
import {
  HARNESSES,
  AGENT_MODELS,
  AGENT_TRIGGERS,
  type Agent,
  type AgentModel,
  type AgentTrigger,
  type HarnessKey
} from '~/agents/contract'
import {
  AGENT_MAX_ORDERS_PER_RUN,
  AGENT_MEMORY_MAX_CHARS,
  clampMaxOrders,
  normalizeToolGrants,
  TOOL_GRANT_KEYS,
  type ToolGrantKey
} from '~/agents/deployContract'
import { isCloudAccountProvider } from '~/bots/accountProviders'
import { isCloudDbProvider } from '~/bots/dbProviders'

const props = defineProps<{
  agent: Agent
  harnessKey: HarnessKey | null
}>()

const emit = defineEmits<{
  change: [payload: { key: HarnessKey; cfg: Record<string, unknown> }]
  close: []
}>()

const { t } = useI18n({ useScope: 'global' })
const memory = useAgentMemory()
const botConnections = useBotConnections()

const def = computed(() => HARNESSES.find((h) => h.key === props.harnessKey) ?? null)
const cfg = computed(() => (props.harnessKey ? props.agent.spec.harness[props.harnessKey] : null))

/** Merge a patch into the current harness config (parent persists it). */
function set(patch: Record<string, unknown>) {
  if (!props.harnessKey) return
  emit('change', { key: props.harnessKey, cfg: patch })
}

// Cadence options: 'manual' gets a translated label, the rest show their id (15m…).
const triggerItems = computed(() =>
  AGENT_TRIGGERS.map((v) => ({ value: v, label: v === 'manual' ? t('agents.trigger.manual') : v }))
)

// Skills are stored as a string[]; edit them as a comma-separated list.
function listValue(key: 'items'): string {
  const v = cfg.value?.[key]
  return Array.isArray(v) ? (v as string[]).join(', ') : ''
}
function setList(raw: string) {
  set({ items: raw.split(',').map((s) => s.trim()).filter(Boolean) })
}

// ── Tools: structured grants ──
const toolsCfg = computed(() => normalizeToolGrants(cfg.value ?? undefined))
const grantKeys = TOOL_GRANT_KEYS
/** Families that only run in the interactive Test tab (badge in the drawer). */
const BROWSER_ONLY: ToolGrantKey[] = ['vector', 'social', 'widgets']

function setGrant(key: ToolGrantKey, on: boolean) {
  const grants = { ...toolsCfg.value.grants, [key]: on }
  // Turning trading off also drops the unattended opt-in — it must never survive
  // invisibly behind a disabled switch.
  set(key === 'trading' && !on ? { grants, unattendedTrading: false } : { grants })
}

const maxOrderItems = Array.from({ length: AGENT_MAX_ORDERS_PER_RUN }, (_, i) => i + 1)

// Cloud connection pickers (deployed runs only — interactive runs use the local
// Connections panel). Loaded lazily when the tools drawer opens.
watch(() => props.harnessKey, (k) => {
  if (k === 'tools' && !botConnections.loaded.value) void botConnections.load()
  if (k === 'memory' && props.agent) void memory.load(props.agent.id)
}, { immediate: true })
watch(() => props.agent.id, (id) => {
  if (props.harnessKey === 'memory' && id) void memory.load(id)
})

const NONE = '__none__'
const dbConnectionItems = computed(() => [
  { value: NONE, label: t('agents.toolsCfg.noConnection') },
  ...botConnections.connections.value
    .filter((c) => isCloudDbProvider(c.providerId))
    .map((c) => ({ value: c.id, label: `${c.label} (${c.providerId})` }))
])
const brokerConnectionItems = computed(() => [
  { value: NONE, label: t('agents.toolsCfg.noConnection') },
  ...botConnections.connections.value
    .filter((c) => isCloudAccountProvider(c.providerId))
    .map((c) => ({ value: c.id, label: `${c.label} (${c.providerId})` }))
])
function setConnection(field: 'dbConnectionId' | 'brokerConnectionId', value: string) {
  set({ [field]: value === NONE ? undefined : value })
}

// ── Memory viewer ──
const memoryDraft = ref('')
const memoryDirty = ref(false)
watch(() => memory.memoryFor(props.agent.id), (text) => {
  if (!memoryDirty.value) memoryDraft.value = text
}, { immediate: true })
function onMemoryInput(v: string) {
  memoryDraft.value = v
  memoryDirty.value = true
}
async function saveMemory() {
  await memory.writeMemory(props.agent.id, 'replace', memoryDraft.value)
  memoryDirty.value = false
}
async function clearMemory() {
  await memory.clearMemory(props.agent.id)
  memoryDraft.value = ''
  memoryDirty.value = false
}

const accentIcon = computed(() => ({
  color: props.agent.accent,
  borderColor: `color-mix(in oklch, ${props.agent.accent} 45%, transparent)`
}))
</script>

<template>
  <div class="drawer" :class="{ 'drawer--open': harnessKey }">
    <div class="drawer-inner">
      <div v-if="def && cfg" class="flex flex-col gap-2.5 border-t border-default px-3 py-2.5">
        <!-- Header: icon · name · description · enable · close -->
        <div class="flex items-start gap-2">
          <span
            class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg border"
            :class="cfg.enabled ? '' : 'border-default text-muted'"
            :style="cfg.enabled ? accentIcon : {}"
          >
            <UIcon :name="def.icon" class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold text-highlighted">{{ t('agents.harness.' + def.key) }}</p>
            <p class="text-[11px] leading-snug text-muted">{{ t('agents.harnessDesc.' + def.key) }}</p>
          </div>
          <USwitch :model-value="cfg.enabled" size="xs" @update:model-value="set({ enabled: $event })" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('agents.close')"
            @click="emit('close')"
          />
        </div>

        <!-- Per-harness fields (only once enabled) -->
        <div v-if="cfg.enabled" class="flex flex-col gap-2">
          <label v-if="harnessKey === 'model'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.model') }}</span>
            <USelect
              :model-value="(cfg.model as AgentModel) ?? AGENT_MODELS[0]"
              :items="[...AGENT_MODELS]"
              size="xs"
              @update:model-value="set({ model: $event })"
            />
          </label>

          <div v-else-if="harnessKey === 'memory'" class="flex flex-col gap-2">
            <label class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.memory') }}</span>
              <UInput
                :model-value="(cfg.note as string) ?? ''"
                size="xs"
                :placeholder="t('agents.ph.memory')"
                @update:model-value="set({ note: $event })"
              />
            </label>
            <!-- The real persistent memory: what the agent has written across runs. -->
            <div class="flex flex-col gap-1">
              <div class="flex items-center gap-2">
                <span class="text-[11px] font-medium text-muted">{{ t('agents.memoryView.label') }}</span>
                <span class="ml-auto font-mono text-[10px] text-dimmed">{{ memoryDraft.length }}/{{ AGENT_MEMORY_MAX_CHARS }}</span>
              </div>
              <UTextarea
                :model-value="memoryDraft"
                :rows="3"
                :maxrows="8"
                autoresize
                size="xs"
                :placeholder="t('agents.memoryView.empty')"
                @update:model-value="onMemoryInput(String($event))"
              />
              <div class="flex items-center justify-end gap-1.5">
                <UButton
                  v-if="memoryDraft"
                  icon="i-lucide-eraser"
                  color="neutral"
                  variant="ghost"
                  size="xs"
                  :label="t('agents.memoryView.clear')"
                  @click="clearMemory"
                />
                <UButton
                  v-if="memoryDirty"
                  icon="i-lucide-check"
                  color="primary"
                  variant="subtle"
                  size="xs"
                  :label="t('agents.memoryView.save')"
                  @click="saveMemory"
                />
              </div>
            </div>
          </div>

          <label v-else-if="harnessKey === 'skills'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.skills') }}</span>
            <UInput
              :model-value="listValue('items')"
              size="xs"
              :placeholder="t('agents.ph.skills')"
              @update:model-value="setList(String($event))"
            />
          </label>

          <div v-else-if="harnessKey === 'tools'" class="flex flex-col gap-2">
            <!-- One switch per tool family. -->
            <div class="flex flex-col gap-1">
              <div
                v-for="key in grantKeys"
                :key="key"
                class="flex items-center gap-2 rounded-md px-1 py-0.5"
              >
                <div class="min-w-0 flex-1">
                  <div class="flex items-center gap-1.5">
                    <span class="text-[12px] text-highlighted">{{ t('agents.toolsCfg.grant.' + key) }}</span>
                    <UBadge
                      v-if="BROWSER_ONLY.includes(key)"
                      :label="t('agents.toolsCfg.testOnly')"
                      color="neutral"
                      variant="subtle"
                      size="sm"
                    />
                  </div>
                  <p class="text-[10px] leading-snug text-dimmed">{{ t('agents.toolsCfg.grantHint.' + key) }}</p>
                </div>
                <USwitch
                  :model-value="toolsCfg.grants[key]"
                  size="xs"
                  @update:model-value="setGrant(key, $event)"
                />
              </div>
            </div>

            <!-- Cloud db connection (deployed runs). -->
            <label v-if="toolsCfg.grants.db" class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('agents.toolsCfg.dbConnection') }}</span>
              <USelect
                :model-value="toolsCfg.dbConnectionId ?? '__none__'"
                :items="dbConnectionItems"
                value-key="value"
                size="xs"
                @update:model-value="setConnection('dbConnectionId', String($event))"
              />
            </label>

            <!-- Cloud broker connection (deployed account reads + trading). -->
            <label v-if="toolsCfg.grants.account || toolsCfg.grants.trading" class="flex flex-col gap-1">
              <span class="text-[11px] font-medium text-muted">{{ t('agents.toolsCfg.brokerConnection') }}</span>
              <USelect
                :model-value="toolsCfg.brokerConnectionId ?? '__none__'"
                :items="brokerConnectionItems"
                value-key="value"
                size="xs"
                @update:model-value="setConnection('brokerConnectionId', String($event))"
              />
              <span class="text-[10px] leading-snug text-dimmed">{{ t('agents.toolsCfg.connectionHint') }}</span>
            </label>

            <!-- Unattended trading: explicit, loud opt-in. -->
            <div v-if="toolsCfg.grants.trading" class="flex flex-col gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2">
              <div class="flex items-center gap-2">
                <div class="min-w-0 flex-1">
                  <span class="text-[12px] font-medium text-highlighted">{{ t('agents.toolsCfg.unattended') }}</span>
                  <p class="text-[10px] leading-snug text-muted">{{ t('agents.toolsCfg.unattendedHint') }}</p>
                </div>
                <USwitch
                  :model-value="toolsCfg.unattendedTrading"
                  size="xs"
                  @update:model-value="set({ unattendedTrading: $event === true })"
                />
              </div>
              <label v-if="toolsCfg.unattendedTrading" class="flex items-center gap-2">
                <span class="flex-1 text-[11px] text-muted">{{ t('agents.toolsCfg.maxOrders') }}</span>
                <USelect
                  :model-value="toolsCfg.maxOrdersPerRun"
                  :items="maxOrderItems"
                  size="xs"
                  class="w-16"
                  @update:model-value="set({ maxOrdersPerRun: clampMaxOrders($event) })"
                />
              </label>
            </div>
          </div>

          <label v-else-if="harnessKey === 'knowledge'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.knowledge') }}</span>
            <UInput
              :model-value="(cfg.note as string) ?? ''"
              size="xs"
              :placeholder="t('agents.ph.knowledge')"
              @update:model-value="set({ note: $event })"
            />
          </label>

          <label v-else-if="harnessKey === 'triggers'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.triggers') }}</span>
            <USelect
              :model-value="(cfg.cadence as AgentTrigger) ?? 'manual'"
              :items="triggerItems"
              value-key="value"
              size="xs"
              @update:model-value="set({ cadence: $event })"
            />
          </label>
        </div>
        <p v-else class="text-[11px] text-dimmed">{{ t('agents.disabledHint') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
/* 0fr → 1fr collapses the row height so the drawer glides open/closed. */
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
  .drawer {
    transition: none;
  }
}
</style>
