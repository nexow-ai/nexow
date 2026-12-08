<script setup lang="ts">
// The network the app runs on. Testnet is the only one live; Mainnet is listed
// so the switch has a home, but stays disabled until it launches.
const { t } = useI18n({ useScope: 'global' })
const { headerMenuSide } = useChromeLayout()
const open = ref(false)
</script>

<template>
  <UPopover v-model:open="open" :content="{ side: headerMenuSide, align: 'end' }">
    <button
      type="button"
      class="mx-1 shrink-0 rounded-full bg-warning/15 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-warning transition-colors hover:bg-warning/25"
      :aria-label="t('header.network.switch')"
    >
      {{ t('header.network.testnet') }}
    </button>

    <template #content>
      <div class="flex w-56 flex-col gap-0.5 p-1.5">
        <p class="px-2 pt-1 pb-1.5 text-xs font-semibold text-highlighted">
          {{ t('header.network.title') }}
        </p>
        <div class="flex items-center gap-2 rounded-md bg-elevated px-2 py-1.5 text-sm">
          <span class="size-2 shrink-0 rounded-full bg-warning" />
          <span class="flex-1">{{ t('header.network.testnet') }}</span>
          <UIcon name="i-lucide-check" class="size-4 text-primary" />
        </div>
        <div class="flex cursor-not-allowed items-center gap-2 rounded-md px-2 py-1.5 text-sm opacity-60" aria-disabled="true">
          <span class="size-2 shrink-0 rounded-full bg-success" />
          <span class="flex-1">{{ t('header.network.mainnet') }}</span>
          <UBadge :label="t('header.network.comingSoon')" color="neutral" variant="subtle" size="xs" />
        </div>
      </div>
    </template>
  </UPopover>
</template>
