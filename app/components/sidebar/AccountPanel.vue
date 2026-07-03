<script setup lang="ts">
// The account side panel shell: header + the Profile / Usage / Security tab bar
// and the active tab body (mirrors LibraryPanel). Each tab component owns its own
// data; Usage is the AI accounting history, the other two await accounts/auth.
const { accountOpen } = useAccount()
const { t } = useI18n()

const tab = ref<'profile' | 'usage' | 'security'>('profile')
const tabItems = computed(() => [
  { value: 'profile', label: t('account.tabProfile'), icon: 'i-lucide-user' },
  { value: 'usage', label: t('account.tabUsage'), icon: 'i-lucide-coins' },
  { value: 'security', label: t('account.tabSecurity'), icon: 'i-lucide-shield' }
])
</script>

<template>
  <aside
    class="h-full shrink-0 overflow-hidden bg-default transition-[width] duration-200 ease-out"
    :class="accountOpen ? 'w-80 border-l border-default' : 'w-0'"
  >
    <div class="flex h-full w-80 flex-col">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex items-center gap-2">
          <UIcon name="i-lucide-circle-user" class="size-4 text-muted" />
          <span class="text-sm font-semibold text-highlighted">{{ $t('account.title') }}</span>
        </div>
        <UButton
          icon="i-lucide-x"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="$t('account.close')"
          @click="accountOpen = false"
        />
      </header>

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-3 py-1.5">
        <UiSegmentedControl :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
      </div>

      <!-- Active tab body -->
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <AccountProfileTab v-if="tab === 'profile'" />
        <AccountUsageTab v-else-if="tab === 'usage'" />
        <AccountSecurityTab v-else />
      </div>
    </div>
  </aside>
</template>
