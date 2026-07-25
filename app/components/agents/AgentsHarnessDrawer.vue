<script setup lang="ts">
// Config drawer for the harness the user selected on the radial. Collapses to zero
// height when nothing is selected (grid-template-rows 0fr→1fr, the same jump-free
// reveal as PlansTab). The enable switch is what lights the node's ring + connector
// line back on the orbit; the per-harness fields below it are free-form config
// merged into the harness's HarnessConfig. Persistence lives in the parent (it owns
// useAgents) — this only emits the patch.
import {
  HARNESSES,
  AGENT_MODELS,
  AGENT_TRIGGERS,
  type Agent,
  type AgentModel,
  type AgentTrigger,
  type HarnessKey
} from '~/agents/contract'

const props = defineProps<{
  agent: Agent
  harnessKey: HarnessKey | null
}>()

const emit = defineEmits<{
  change: [payload: { key: HarnessKey; cfg: Record<string, unknown> }]
  close: []
}>()

const { t } = useI18n({ useScope: 'global' })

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

// Skills / tools are stored as a string[]; edit them as a comma-separated list.
function listValue(key: 'items'): string {
  const v = cfg.value?.[key]
  return Array.isArray(v) ? (v as string[]).join(', ') : ''
}
function setList(raw: string) {
  set({ items: raw.split(',').map((s) => s.trim()).filter(Boolean) })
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

          <label v-else-if="harnessKey === 'memory'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.memory') }}</span>
            <UInput
              :model-value="(cfg.note as string) ?? ''"
              size="xs"
              :placeholder="t('agents.ph.memory')"
              @update:model-value="set({ note: $event })"
            />
          </label>

          <label v-else-if="harnessKey === 'skills'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.skills') }}</span>
            <UInput
              :model-value="listValue('items')"
              size="xs"
              :placeholder="t('agents.ph.skills')"
              @update:model-value="setList(String($event))"
            />
          </label>

          <label v-else-if="harnessKey === 'tools'" class="flex flex-col gap-1">
            <span class="text-[11px] font-medium text-muted">{{ t('agents.fields.tools') }}</span>
            <UInput
              :model-value="listValue('items')"
              size="xs"
              :placeholder="t('agents.ph.tools')"
              @update:model-value="setList(String($event))"
            />
          </label>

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
