<script setup lang="ts">
// The account side panel shell: header + Profile / Inbox / Contacts / Reputation /
// Usage / Store / Notices / Packs / Plans tab bar and the active tab body (mirrors
// LibraryPanel). Store is the marketplace seller/buyer ledger. Security lives in
// Settings.
import { notify } from '~/utils/notify'
import { signOutAndClean } from '~/accounts/logout'
import { bankWorkspaceThenSignOut } from '~/accounts/signOutFlows'
import { storageModeRef } from '~/sync/mode'
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'

const { accountOpen, accountTab, accountTabRequest } = useAccount()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const panelInfo = usePanelInfoMenu('account')
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

// Inbox tab badge: answerable notifications or a pending connection request —
// both read the shared singleton stores the dock already loads/subscribes.
const notifications = useCommunityNotifications()
const connectionRequests = useConnectionRequests()
onMounted(() => { void connectionRequests.ensureLoaded() })
const inboxBadge = computed(() =>
  connectionRequests.incomingCount.value > 0
  || notifications.items.value.some(
    (n) => !n.read && (ANSWERABLE_NOTIFICATION_TYPES as readonly string[]).includes(n.type)
  )
)

// Messages (DMs + relations) moved to Community → Messages; its singletons are
// wired by CommunityPanel now.
// Shared with useAccount so `/?account=plans` can both drive and read it.
const tab = accountTab

// Outside surfaces can request a specific tab while opening the panel.
watch(accountTabRequest, (req) => {
  if (req) tab.value = req.tab
}, { immediate: true })

// Sign-out routes through a mode-aware modal. Cloud mode: one action — the cloud
// keeps the work, the device is cleaned. Privacy mode: bank the workspace under
// the account first (default), or explicitly erase it (shared/public computer).
const signOutOpen = ref(false)
const signingOut = ref(false)
const signOutMode = computed(() => storageModeRef().value)

function requestSignOut() {
  signOutOpen.value = true
}

// The header identity jumps to Profile when another account tab is showing.
function openMyProfile() {
  tab.value = 'profile'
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
  { value: 'profile', label: t('account.tabProfile'), icon: 'i-lucide-circle-user' },
  { value: 'inbox', label: t('account.tabInbox'), icon: 'i-lucide-inbox', chip: { show: inboxBadge.value } },
  { value: 'contacts', label: t('account.tabContacts'), icon: 'i-lucide-contact' },
  { value: 'reputation', label: t('account.tabReputation'), icon: 'i-lucide-award' },
  { value: 'usage', label: t('account.tabUsage'), icon: 'i-lucide-coins' },
  { value: 'store', label: t('account.tabStore'), icon: 'i-lucide-store' },
  { value: 'notices', label: t('account.tabNotices'), icon: 'i-lucide-history' },
  { value: 'tokenPacks', label: t('account.tabTokenPacks'), icon: 'i-lucide-package' },
  { value: 'plans', label: t('account.tabPlans'), icon: 'i-lucide-sparkles' }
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
      <header class="chrome-panel-header">
        <UTooltip :text="$t('account.viewProfile')" class="min-w-0">
          <button
            type="button"
            class="-mx-1.5 flex min-w-0 items-center gap-2 rounded-md px-1.5 py-1 text-left transition hover:bg-elevated"
            :aria-label="$t('account.viewProfile')"
            @click="openMyProfile"
          >
            <UAvatar
              :src="auth.profile.value?.avatar_url ?? undefined"
              :alt="auth.profile.value?.display_name ?? auth.email.value ?? 'account'"
              size="2xs"
            />
            <span class="truncate text-sm font-semibold text-highlighted">
              {{ auth.profile.value?.display_name || auth.email.value }}
            </span>
            <UIcon name="i-lucide-chevron-right" class="size-3.5 shrink-0 text-dimmed" />
          </button>
        </UTooltip>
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
      <AccountSwitcher embedded />

      <UiPanelTabs v-model="tab" :items="tabItems" />

      <!-- Active tab body. Profile and Store own their own scroll/padding; the rest share a pad. -->
      <div
        class="min-h-0 flex-1"
        :class="tab === 'profile' || tab === 'store' ? 'overflow-hidden' : 'overflow-y-auto p-2'"
      >
        <AccountProfileTab v-if="tab === 'profile'" />
        <AccountInboxTab v-else-if="tab === 'inbox'" />
        <AccountContactsTab v-else-if="tab === 'contacts'" />
        <AccountReputationTab v-else-if="tab === 'reputation'" />
        <AccountUsageTab v-else-if="tab === 'usage'" />
        <MarketplaceMyListings v-else-if="tab === 'store'" class="h-full" />
        <AccountNoticesTab v-else-if="tab === 'notices'" />
        <AccountTokenPacksTab v-else-if="tab === 'tokenPacks'" />
        <AccountPlansTab v-else />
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
