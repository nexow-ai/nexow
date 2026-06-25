<script setup lang="ts">
const { connectorsOpen } = useConnectorsPanel()
</script>

<template>
  <aside
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="connectorsOpen ? 'w-80 border-l border-default' : 'w-0'"
  >
    <div class="flex h-full w-80 flex-col">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-plug" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('connectors.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('connectors.close')"
          @click="connectorsOpen = false"
        />
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <SidebarConnectorsList />
      </div>
    </div>
  </aside>
</template>
