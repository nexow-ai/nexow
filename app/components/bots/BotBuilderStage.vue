<script setup lang="ts">
// The bot builder "stage": the visual workflow (BotHub) + the per-node config
// drawer (BotNodeDrawer) + the save/reset row. Extracted so the SAME builder body
// renders in two places against one shared reactive draft — compact inside the
// narrow Bots side panel, and roomy (`expanded`) inside the full-canvas overlay.
// It owns no state: everything comes in via props and every edit goes back out as
// an event the panel applies to the working BotBuilder.
import type { BotBuilder, BotNodeId } from '~/bots/builder'
import { HUB_LAYOUT } from '~/bots/builder'
import type { ProcessorKind, Delivery } from '~/bots/contract'
import type { CloudConnection } from '~/composables/bots/useBotConnections'
import BotCreationSequence from './BotCreationSequence.vue'
import BotNodeDrawer from './BotNodeDrawer.vue'

const props = withDefaults(defineProps<{
  builder: BotBuilder
  selected: BotNodeId | null
  connections: CloudConnection[]
  saving: boolean
  saveError: string
  editing: boolean
  expanded?: boolean
  visitedNodes?: readonly BotNodeId[]
  creationPhase?: import('~/bots/creationSequence').CreationPhase
  generating?: boolean
  aiPhase?: 'thinking' | 'writing' | null
  genError?: string
}>(), {
  expanded: false,
  visitedNodes: () => [],
  creationPhase: 'configuring',
  generating: false,
  aiPhase: null,
  genError: ''
})

const emit = defineEmits<{
  select: [id: BotNodeId]
  patch: [patch: Partial<BotBuilder>]
  pickProcessor: [kind: ProcessorKind]
  toggleDelivery: [delivery: Delivery]
  closeDrawer: []
  save: []
  newBot: []
}>()

const { t } = useI18n({ useScope: 'global' })

const nodeLabel: Record<BotNodeId, () => string> = {
  source: () => t('bots.node.source'),
  trigger: () => t('bots.node.trigger'),
  processor: () => t('bots.proc.' + props.builder.processor),
  'out-notify': () => t('bots.node.outNotify'),
  'out-bus': () => t('bots.node.outBus'),
  'out-db': () => t('bots.node.outDb')
}

const pickerNodes = HUB_LAYOUT.filter((n) => !n.comingSoon)
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- Dynamic sequence diagram: the creation pipeline wired step by step. -->
    <BotCreationSequence
      :builder="builder"
      :visited-nodes="visitedNodes"
      :phase="creationPhase"
      :generating="generating"
      :ai-phase="aiPhase"
      :saving="saving"
      :save-error="saveError"
      :gen-error="genError"
      :editing="editing"
      :expanded="expanded"
      @select="emit('select', $event)"
    />
    <p class="-mt-1 text-center text-[11px] text-dimmed">{{ t('bots.seq.hint') }}</p>

    <!-- Node picker — tap to open the config drawer for each pipeline step. -->
    <div class="flex flex-wrap justify-center gap-1">
      <button
        v-for="n in pickerNodes"
        :key="n.id"
        type="button"
        class="inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] font-medium transition"
        :class="[
          selected === n.id ? 'border-primary/60 bg-primary/10 text-highlighted' : 'border-default text-muted hover:text-highlighted',
          visitedNodes.includes(n.id) ? 'ring-1 ring-success/30' : ''
        ]"
        :aria-pressed="selected === n.id"
        :aria-label="nodeLabel[n.id]()"
        @click="emit('select', n.id)"
      >
        <UIcon :name="n.icon" class="size-3" />
        {{ nodeLabel[n.id]() }}
      </button>
    </div>

    <!-- Config for the selected node. -->
    <BotNodeDrawer
      :builder="builder"
      :node="selected"
      :connections="connections"
      @patch="emit('patch', $event)"
      @pick-processor="emit('pickProcessor', $event)"
      @toggle-delivery="emit('toggleDelivery', $event)"
      @close="emit('closeDrawer')"
    />

    <!-- Save / reset. -->
    <div class="flex flex-col gap-1.5">
      <p v-if="saveError" class="truncate text-xs text-error" :title="saveError">{{ saveError }}</p>
      <div class="flex items-center justify-between gap-2">
        <UButton :label="t('bots.newBot')" icon="i-lucide-file-plus-2" color="neutral" variant="ghost" size="xs" @click="emit('newBot')" />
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
