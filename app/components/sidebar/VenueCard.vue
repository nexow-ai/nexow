<script setup lang="ts">
import { computed } from 'vue'
import { CAPABILITY_BADGES, type CatalogVenue } from '~/connectors/connectionCatalog'

const props = defineProps<{ venue: CatalogVenue; connectionCount: number }>()
defineEmits<{ select: [] }>()

const cap = computed(() => CAPABILITY_BADGES[props.venue.capabilities[0] ?? 'data'])
</script>

<template>
  <button
    type="button"
    class="flex w-full items-center gap-2.5 rounded-lg border border-default p-2 text-left transition hover:border-primary/50 hover:bg-elevated/50"
    :class="venue.available ? '' : 'opacity-70'"
    @click="$emit('select')"
  >
    <!-- Logo or monogram fallback. Logo tile is always white (both themes) so
         dark-on-transparent logos stay legible in dark mode. -->
    <div
      class="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md"
      :class="venue.logoUrl ? 'bg-white' : 'bg-elevated'"
    >
      <img v-if="venue.logoUrl" :src="venue.logoUrl" :alt="venue.name" class="size-full object-contain p-1">
      <span v-else class="text-sm font-semibold text-muted">{{ venue.name.charAt(0) }}</span>
    </div>

    <div class="min-w-0 flex-1">
      <div class="flex items-center gap-1.5">
        <span class="truncate text-sm font-medium text-highlighted">{{ venue.name }}</span>
      </div>
      <div class="mt-0.5 flex flex-wrap items-center gap-1.5">
        <span
          class="rounded px-1.5 py-0.5 text-[10px] font-medium"
          :class="cap.class"
        >{{ $t(cap.labelKey) }}</span>
        <span
          v-if="venue.beta"
          class="rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning"
        >{{ $t('connectors.catalog.beta') }}</span>
        <span
          v-else-if="venue.available"
          class="rounded bg-success/15 px-1.5 py-0.5 text-[10px] font-medium text-success"
        >{{ $t('connectors.catalog.available') }}</span>
        <span
          v-else
          class="rounded bg-elevated px-1.5 py-0.5 text-[10px] font-medium text-dimmed"
        >{{ $t('connectors.catalog.comingSoon') }}</span>
        <span
          v-if="connectionCount > 0"
          class="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-medium text-primary"
        >{{ $t('connectors.catalog.accounts', { count: connectionCount }) }}</span>
      </div>
    </div>

    <UIcon name="i-lucide-chevron-right" class="size-4 shrink-0 text-dimmed" />
  </button>
</template>
