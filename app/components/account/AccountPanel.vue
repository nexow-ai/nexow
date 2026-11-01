<script setup lang="ts">
// The account side panel shell: header + Profile / Reputation / Inbox / Contacts /
// Usage / Notices / Plans tab bar and the active tab body (mirrors LibraryPanel).
// Plans hosts Plans / Packs / Billing as subtabs. Security lives in Settings, and
// Store lives in the Marketplace panel. Reputation was a top-level panel until
// 2026-11-01 and folded back in here as a tab.
import { notify } from '~/utils/notify'
import { signOutAndClean } from '~/accounts/logout'
import { bankWorkspaceThenSignOut } from '~/accounts/signOutFlows'
import { storageModeRef } from '~/sync/mode'
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import { publicProfilePath, publicProfileUrl } from '~/utils/profile/publicUrl'

const { accountOpen, accountTab, accountTabRequest } = useAccount()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => accountOpen.value && isPanelExpanded('account'))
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

// The Reputation tab's body exposes its refresh, which the title bar wears while
// that tab is showing (the house pattern: chrome actions live in the title bar).
// The wall is a Supabase fan-out (posts, follows, comments, boards, bots) plus the
// notice log, so it is mounted only while the panel is OPEN on that tab — the
// stack warms every panel at boot, and a closed one must not pay for the wall.
// Reopening reloads, which is also how the wall stays honest about a badge that
// was earned while it was closed.
const wall = ref<{ refresh: () => void, loading: boolean } | null>(null)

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

// Public /<username> — header identity opens it in a new tab (and can copy it).
const myUsername = computed(() => auth.profile.value?.username ?? null)
const myProfilePath = computed(() => (myUsername.value ? publicProfilePath(myUsername.value) : null))
const myProfileUrl = computed(() => (myUsername.value ? publicProfileUrl(myUsername.value) : ''))
const displayName = computed(
  () => auth.profile.value?.display_name || auth.email.value || t('account.title')
)

async function copyPublicProfileLink() {
  if (!myProfileUrl.value || !import.meta.client || !navigator?.clipboard) return
  try {
    await navigator.clipboard.writeText(myProfileUrl.value)
    notify({
      level: 'success',
      title: t('account.profile.publicLinkCopied'),
      record: false,
      force: true,
      duration: 2000
    })
  } catch {
    notify({
      level: 'info',
      title: t('account.profile.publicLinkCopied'),
      description: myProfileUrl.value,
      record: false,
      force: true
    })
  }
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
  { value: 'reputation', label: t('account.tabReputation'), icon: 'i-lucide-award' },
  { value: 'inbox', label: t('account.tabInbox'), icon: 'i-lucide-inbox', chip: { show: inboxBadge.value } },
  { value: 'contacts', label: t('account.tabContacts'), icon: 'i-lucide-contact' },
  { value: 'usage', label: t('account.tabUsage'), icon: 'i-lucide-coins' },
  { value: 'notices', label: t('account.tabNotices'), icon: 'i-lucide-history' },
  { value: 'plans', label: t('account.tabPlans'), icon: 'i-lucide-sparkles' }
])
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      accountOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: accountOpen ? widthFor('account') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="'account'" />
    <UiPanelInfoMenu :panel-id="'account'" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor('account') + 'px' }"
    >
      <header class="chrome-panel-header">
        <!-- Identity: open public profile in a new tab + copy its link. Kept at
             bar height (no py / negative margins) so the pill can't overflow the
             1.5rem chrome header. -->
        <div class="flex min-w-0 items-center gap-0.5">
          <UTooltip
            :text="myProfilePath ? $t('account.profile.viewPublic') : displayName"
            class="min-w-0"
          >
            <NuxtLink
              v-if="myProfilePath"
              :to="myProfilePath"
              target="_blank"
              rel="noopener noreferrer"
              class="flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1 text-left transition-colors hover:bg-elevated"
              :aria-label="$t('account.profile.viewPublic')"
            >
              <UAvatar
                :src="auth.profile.value?.avatar_url ?? undefined"
                :alt="displayName"
                size="2xs"
                class="shrink-0"
              />
              <span class="truncate text-xs font-semibold text-highlighted">
                {{ displayName }}
              </span>
              <UIcon name="i-lucide-external-link" class="size-3 shrink-0 text-dimmed" />
            </NuxtLink>
            <span
              v-else
              class="flex h-6 min-w-0 max-w-full items-center gap-1.5 rounded-md px-1"
            >
              <UAvatar
                :src="auth.profile.value?.avatar_url ?? undefined"
                :alt="displayName"
                size="2xs"
                class="shrink-0"
              />
              <span class="truncate text-xs font-semibold text-highlighted">
                {{ displayName }}
              </span>
            </span>
          </UTooltip>
          <UTooltip v-if="myProfilePath" :text="$t('account.profile.copyPublicLink')">
            <UButton
              icon="i-lucide-link"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :aria-label="$t('account.profile.copyPublicLink')"
              @click="copyPublicProfileLink"
            />
          </UTooltip>
        </div>
        <div class="flex shrink-0 items-center gap-1">
          <UTooltip v-if="tab === 'reputation'" :text="t('account.reputation.refresh')">
            <UButton
              icon="i-lucide-refresh-cw"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              :loading="wall?.loading === true"
              :aria-label="t('account.reputation.refresh')"
              @click="wall?.refresh()"
            />
          </UTooltip>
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
          <UiPanelExpandButton :panel-id="'account'" />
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

      <!-- Not flush: the account switcher above holds these tabs off the title bar,
           so the row stands on a rule of its own. -->
      <UiPanelTabs v-model="tab" :items="tabItems" :flush="false" />

      <!-- Active tab body. Profile and Reputation own their own scroll/padding
           (Reputation pins its score header over one scroller); the rest share a pad. -->
      <div
        class="min-h-0 flex-1"
        :class="tab === 'profile' || tab === 'reputation' ? 'overflow-hidden' : 'overflow-y-auto p-2'"
      >
        <AccountProfileTab v-if="tab === 'profile'" />
        <template v-else-if="tab === 'reputation'">
          <AccountReputationTab v-if="accountOpen" ref="wall" />
        </template>
        <AccountInboxTab v-else-if="tab === 'inbox'" />
        <AccountContactsTab v-else-if="tab === 'contacts'" />
        <AccountUsageTab v-else-if="tab === 'usage'" />
        <AccountNoticesTab v-else-if="tab === 'notices'" />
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
