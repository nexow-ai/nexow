<script setup lang="ts">
// The account side panel shell: header + the Profile / Usage tab bar and the active
// tab body (mirrors LibraryPanel). Security lives in the signed-in header menu, not
// the tab bar. Each tab component owns its own data; Usage is the AI accounting
// history, Profile/Security drive auth + sync.
import { notify } from '~/utils/notify'
import { wipeLocalData } from '~/backup'

const { accountOpen } = useAccount()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('account')
const { t } = useI18n()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { accounts: storedAccounts } = useAccounts()
const showAccountSwitcher = computed(
  () => auth.isAuthenticated.value || storedAccounts.value.length > 0
)

const tab = ref<'profile' | 'usage' | 'plans' | 'security'>('profile')
const menuOpen = ref(false)

// Sign-out routes through a choice modal: keep this device's data (safe default) or
// erase it (shared/public computer). A plain sign-out never wipes on its own.
const signOutOpen = ref(false)
const signingOut = ref(false)

function requestSignOut() {
  menuOpen.value = false
  signOutOpen.value = true
}

function openSecurity() {
  menuOpen.value = false
  tab.value = 'security'
}

async function signOutKeep() {
  signingOut.value = true
  try {
    await auth.signOut()
    signOutOpen.value = false
    notify({ level: 'success', title: t('account.security.signOut') })
  } finally {
    signingOut.value = false
  }
}

async function signOutClear() {
  signingOut.value = true
  try {
    await auth.signOut()
    await wipeLocalData()
    if (import.meta.client) window.location.reload()
  } catch (e) {
    signingOut.value = false
    notify({ level: 'error', title: t('account.security.signOut'), description: e instanceof Error ? e.message : String(e) })
  }
}
const tabItems = computed(() => [
  { value: 'profile', label: t('account.tabProfile'), icon: 'i-lucide-user' },
  { value: 'usage', label: t('account.tabUsage'), icon: 'i-lucide-coins' },
  { value: 'plans', label: t('account.tabPlans'), icon: 'i-lucide-sparkles' }
])
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      accountOpen ? 'border-l border-default' : '',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: accountOpen ? widthFor('account') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'account'" />
    <UiPanelInfoMenu :panel-id="'account'" />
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
          <UPopover
            v-if="auth.isAuthenticated.value"
            v-model:open="menuOpen"
            :content="{ side: 'bottom', align: 'end' }"
          >
            <UButton
              icon="i-lucide-ellipsis-vertical"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('account.moreActions')"
              :class="menuOpen ? 'bg-elevated' : ''"
            />
            <template #content>
              <div class="flex w-44 flex-col p-1">
                <button
                  type="button"
                  class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted transition-colors hover:bg-elevated"
                  @click="openSecurity"
                >
                  <UIcon name="i-lucide-shield" class="size-4 shrink-0 text-muted" />
                  <span class="flex-1 truncate">{{ $t('account.tabSecurity') }}</span>
                </button>
                <div class="-mx-1 my-1 h-px bg-border" />
                <button
                  type="button"
                  class="flex items-center gap-2 rounded-md bg-error/10 px-2 py-1.5 text-left text-sm text-error transition-colors hover:bg-error/15 disabled:opacity-60"
                  :disabled="signingOut"
                  @click="requestSignOut"
                >
                  <UIcon name="i-lucide-log-out" class="size-4 shrink-0 text-error" />
                  <span class="flex-1 truncate">{{ $t('account.security.signOut') }}</span>
                </button>
              </div>
            </template>
          </UPopover>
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

      <!-- Account switcher (signed in, or when other accounts are stored on device) -->
      <div
        v-if="showAccountSwitcher"
        class="shrink-0 border-b border-default px-3 py-2"
      >
        <AccountSwitcher />
      </div>

      <!-- Tabs -->
      <div class="shrink-0 border-b border-default px-3 py-1.5">
        <UiSegmentedControl fill :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
      </div>

      <!-- Active tab body -->
      <div class="min-h-0 flex-1 overflow-y-auto p-2">
        <AccountProfileTab v-if="tab === 'profile'" />
        <AccountUsageTab v-else-if="tab === 'usage'" />
        <AccountPlansTab v-else-if="tab === 'plans'" />
        <AccountSecurityTab v-else />
      </div>
    </div>

    <!-- Auth + sync-merge sheets teleport to <body>, so they show even when
         the panel is collapsed to width 0. -->
    <AccountAuthModal />
    <AccountSyncMergeSheet />
    <AccountSignOutModal
      v-model:open="signOutOpen"
      :busy="signingOut"
      @keep="signOutKeep"
      @clear="signOutClear"
    />
  </aside>
</template>
