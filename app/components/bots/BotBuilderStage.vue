<script setup lang="ts">
// The bot builder "stage": the visual workflow (BotHub) + the per-node config
// drawer (BotNodeDrawer) + the save/reset row. Extracted so the SAME builder body
// renders in two places against one shared reactive draft — compact inside the
// narrow Bots side panel, and roomy (`expanded`) inside the full-canvas overlay.
// It owns no state: everything comes in via props and every edit goes back out as
// an event the panel applies to the working BotBuilder.
import type { BotBuilder, BotNodeId } from '~/bots/builder'
import type { ProcessorKind, Delivery } from '~/bots/contract'
import type { CloudConnection } from '~/composables/bots/useBotConnections'

withDefaults(defineProps<{
  builder: BotBuilder
  selected: BotNodeId | null
  connections: CloudConnection[]
  saving: boolean
  saveError: string
  editing: boolean
  expanded?: boolean
}>(), { expanded: false })

const emit = defineEmits<{
  select: [id: BotNodeId]
  patch: [patch: Partial<BotBuilder>]
  pickProcessor: [kind: ProcessorKind]
  toggleDelivery: [delivery: Delivery]
  closeDrawer: []
  save: []
  newBot: []
}>()

const { t } = useI18n()
</script>

<template>
  <div class="flex flex-col gap-3">
    <!-- The visual workflow: the bot glowing at the center of its orbit. -->
    <div class="overflow-hidden rounded-xl border border-default bg-elevated/30" :class="expanded ? 'p-5' : 'p-3'">
      <BotHub :builder="builder" :selected="selected" :expanded="expanded" @select="emit('select', $event)" />
    </div>
    <p v-if="!selected" class="-mt-1.5 text-center text-[11px] text-dimmed">{{ t('bots.selectNode') }}</p>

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
