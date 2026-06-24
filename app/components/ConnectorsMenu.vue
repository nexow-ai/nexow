<script setup lang="ts">
import { useConnectors } from '~/composables/useConnectors'

const { connections } = useConnectors()

// Number of providers actively connected (with a stored key).
const connectedCount = computed(() => Object.keys(connections.value).length)
</script>

<template>
  <!-- Popover handles open state, outside-click dismissal and positioning -->
  <UPopover :content="{ align: 'end', side: 'bottom', sideOffset: 4 }">
    <UButton
      icon="i-lucide-plug"
      color="neutral"
      variant="ghost"
      size="sm"
      :label="connectedCount ? `Connectors · ${connectedCount}` : 'Connectors'"
    />

    <!-- Panel -->
    <template #content>
      <div class="w-80 rounded-xl border border-default bg-default p-2 shadow-lg">
        <ConnectorsList />
      </div>
    </template>
  </UPopover>
</template>
