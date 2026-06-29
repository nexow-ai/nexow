<script setup lang="ts">
const { communityOpen } = useCommunity()
</script>

<template>
  <aside
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="communityOpen ? 'w-80 border-l border-default' : 'w-0'"
  >
    <div class="flex h-full w-80 flex-col">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-users" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('community.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('community.close')"
          @click="communityOpen = false"
        />
      </header>

      <div class="min-h-0 flex-1 overflow-y-auto">
        <div class="flex flex-col items-center justify-center gap-2 p-6 text-center">
          <UIcon name="i-lucide-users" class="size-8 text-dimmed" />
          <p class="text-sm text-muted">{{ $t('community.comingSoon') }}</p>
        </div>
      </div>
    </div>
  </aside>
</template>
