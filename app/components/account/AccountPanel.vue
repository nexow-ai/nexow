<script setup lang="ts">
// The account side panel shell: header + the Profile / Usage / Plans / Security tab
// bar and the active tab body (mirrors LibraryPanel). Each tab component owns its
// own data; Usage is the AI accounting history, Profile/Security drive auth + sync.
import { notify } from '~/utils/notify'
import { signOutAndClean } from '~/accounts/logout'
import { bankWorkspaceThenSignOut } from '~/accounts/signOutFlows'
import { storageModeRef } from '~/sync/mode'

const { accountOpen } = useAccount()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('account')
const { t } = useI18n()
const auth = useAuth()

const tab = ref<'profile' | 'usage' | 'plans' | 'security'>('profile')

// Sign-out routes through a mode-aware modal. Cloud mode: one action — the cloud
// keeps the work, the device is cleaned. Privacy mode: bank the workspace under
// the account first (default), or explicitly erase it (shared/public computer).
const signOutOpen = ref(false)
const signingOut = ref(false)
const signOutMode = computed(() => storageModeRef().value)

function requestSignOut() {
  signOutOpen.value = true
}

// Cloud confirm AND privacy-mode erase: plain clean sign-out (no banking).
// signOutAndClean flushes, tears down, signs out, wipes and reloads — on success
// nothing after it runs, so the busy flag stays up until the reload lands.
async function signOutClean() {
  signingOut.value = true
  try {
    await signOutAndClean()
  } catch (e) {
    signingOut.value = false
    notify({ level: 'error', title: t('account.security.signOut'), description: e instanceof Error ? e.message : String(e) })
  }
}

// Privacy-mode default: bank the workspace under the account FIRST; a failed
// bank aborts the sign-out — this device holds the only copy.
async function signOutBanked() {
  signingOut.value = true
  try {
    await bankWorkspaceThenSignOut()
  } catch (e) {
    signingOut.value = false
    notify({ level: 'error', title: t('account.security.signOutConfirm.bankFailed'), description: e instanceof Error ? e.message : String(e) })
  }
}
const tabItems = computed(() => [
  { value: 'profile', label: t('account.tabProfile'), icon: 'i-lucide-user' },
  { value: 'usage', label: t('account.tabUsage'), icon: 'i-lucide-coins' },
  { value: 'plans', label: t('account.tabPlans'), icon: 'i-lucide-sparkles' },
  { value: 'security', label: t('account.tabSecurity'), icon: 'i-lucide-shield' }
])
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      accountOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: accountOpen ? widthFor('account') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable" :panel-id="'account'" />
    <UiPanelInfoMenu :panel-id="'account'" />
    <div class="flex h-full flex-col" :style="{ width: widthFor('account') + 'px' }">
      <header class="chrome-panel-header flex h-8 shrink-0 items-center justify-between gap-2 border-b border-default px-3">
        <div class="flex min-w-0 items-center gap-2">
          <UAvatar
            :src="auth.profile.value?.avatar_url ?? undefined"
            :alt="auth.profile.value?.display_name ?? auth.email.value ?? 'account'"
            size="2xs"
          />
          <span class="truncate text-sm font-semibold text-highlighted">
            {{ auth.profile.value?.display_name || auth.email.value }}
          </span>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UTooltip :text="$t('account.security.signOut')">
            <UButton
              icon="i-lucide-log-out"
              color="error"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('account.security.signOut')"
              :disabled="signingOut"
              @click="requestSignOut"
            />
          </UTooltip>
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

      <!-- Account switcher (the panel lives behind the auth wall — always signed in) -->
      <div class="shrink-0 border-b border-default px-3 py-2">
        <AccountSwitcher />
      </div>

      <!-- Tabs -->
      <div class="chrome-panel-subheader px-3">
        <UiSegmentedControl variant="tabs" fill :model-value="tab" :items="tabItems" @update:model-value="tab = $event as typeof tab" />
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
    <AccountSignOutModal
      v-model:open="signOutOpen"
      :mode="signOutMode"
      :busy="signingOut"
      @confirm="signOutClean"
      @bank="signOutBanked"
      @erase="signOutClean"
    />
  </aside>
</template>
