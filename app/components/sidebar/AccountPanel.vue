<script setup lang="ts">
// The account side panel shell: header + the Profile / Usage / Security tab bar
// and the active tab body (mirrors LibraryPanel). Each tab component owns its own
// data; Usage is the AI accounting history, Profile/Security drive auth + sync.
const { accountOpen } = useAccount()
const { widthFor, panelOverlay, panelResizable, isResizing } = usePanelBehavior()
const { t } = useI18n()
const auth = useAuth()
const { openAuth } = useAuthModal()

const tab = ref<'profile' | 'bots' | 'usage' | 'security'>('profile')
const tabItems = computed(() => [
  { value: 'profile', label: t('account.tabProfile'), icon: 'i-lucide-user' },
  { value: 'bots', label: t('account.tabBots'), icon: 'i-lucide-bot' },
  { value: 'usage', label: t('account.tabUsage'), icon: 'i-lucide-coins' },
  { value: 'security', label: t('account.tabSecurity'), icon: 'i-lucide-shield' }
])
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      panelOverlay ? 'bg-default/80 backdrop-blur' : 'bg-default',
      accountOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: accountOpen ? widthFor('account') + 'px' : '0px' }"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'account'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('account') + 'px' }">
      <header class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex min-w-0 items-center gap-2">
          <template v-if="auth.isAuthenticated.value">
            <UAvatar
              :src="auth.profile.value?.avatar_url ?? undefined"
              :alt="auth.profile.value?.display_name ?? auth.email.value ?? 'account'"
              size="2xs"
            />
            <span class="truncate text-sm font-semibold text-highlighted">
              {{ auth.profile.value?.display_name || auth.email.value }}
            </span>
          </template>
          <template v-else>
            <UIcon name="i-lucide-circle-user" class="size-4 text-muted" />
            <span class="text-sm font-semibold text-highlighted">{{ $t('account.title') }}</span>
          </template>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UButton
            v-if="!auth.isAuthenticated.value"
            :label="$t('account.signIn')"
            icon="i-lucide-log-in"
            color="primary"
            variant="subtle"
            size="3xs"
            @click="openAuth('email')"
          />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('account.close')"
            @click="accountOpen = false"
          />
        </div>
      </header>

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-3 py-1.5">
        <UiSegmentedControl :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
      </div>

      <!-- Active tab body -->
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <AccountProfileTab v-if="tab === 'profile'" />
        <AccountBotsTab v-else-if="tab === 'bots'" />
        <AccountUsageTab v-else-if="tab === 'usage'" />
        <AccountSecurityTab v-else />
      </div>
    </div>

    <!-- Auth + sync-reconcile modals teleport to <body>, so they show even when
         the panel is collapsed to width 0. -->
    <AccountAuthModal />
    <AccountSyncReconcileModal />
  </aside>
</template>
