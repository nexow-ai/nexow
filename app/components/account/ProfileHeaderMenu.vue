<script setup lang="ts">
// Signed-in visitor menu for the public /<username> page header: avatar button
// opening a popover with quick links (open app, my public profile) and sign out.
// Sign-out mirrors AccountPanel: mode-aware modal + the shared flows.
import { notify } from '~/utils/notify'
import { signOutAndClean } from '~/accounts/logout'
import { bankWorkspaceThenSignOut } from '~/accounts/signOutFlows'
import { storageModeRef } from '~/sync/mode'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()

const menuOpen = ref(false)
const signOutOpen = ref(false)
const signingOut = ref(false)
const signOutMode = computed(() => storageModeRef().value)

const myUsername = computed(() => auth.profile.value?.username ?? null)
const myProfilePath = computed(() => (myUsername.value ? `/${myUsername.value}` : null))
const displayName = computed(() => auth.profile.value?.display_name || auth.email.value || t('account.title'))

function requestSignOut() {
  menuOpen.value = false
  signOutOpen.value = true
}

// Cloud confirm AND privacy-mode erase: plain clean sign-out (no banking).
// signOutAndClean wipes the device and reloads — on success nothing after it runs.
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
</script>

<template>
  <UPopover v-model:open="menuOpen" :content="{ side: 'bottom', align: 'end' }">
    <button
      type="button"
      class="flex items-center gap-1.5 rounded-full border border-default bg-elevated/40 py-0.5 pl-0.5 pr-2 transition-colors hover:bg-elevated"
      :class="menuOpen ? 'bg-elevated' : ''"
      :aria-label="$t('account.moreActions')"
    >
      <UAvatar :src="auth.profile.value?.avatar_url ?? undefined" :alt="displayName" size="2xs" />
      <span class="max-w-28 truncate text-xs font-medium text-highlighted">{{ displayName }}</span>
      <UIcon name="i-lucide-chevron-down" class="size-3.5 shrink-0 text-dimmed" />
    </button>
    <template #content>
      <div class="flex w-48 flex-col p-1">
        <NuxtLink
          v-if="myProfilePath"
          :to="myProfilePath"
          class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted transition-colors hover:bg-elevated"
          @click="menuOpen = false"
        >
          <UIcon name="i-lucide-user" class="size-4 shrink-0 text-muted" />
          <span class="flex-1 truncate">{{ $t('account.profile.myProfile') }}</span>
        </NuxtLink>
        <NuxtLink
          to="/"
          class="flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-highlighted transition-colors hover:bg-elevated"
          @click="menuOpen = false"
        >
          <UIcon name="i-lucide-layout-dashboard" class="size-4 shrink-0 text-muted" />
          <span class="flex-1 truncate">{{ $t('account.profile.openApp') }}</span>
        </NuxtLink>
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

  <AccountSignOutModal
    v-model:open="signOutOpen"
    :mode="signOutMode"
    :busy="signingOut"
    @confirm="signOutClean"
    @bank="signOutBanked"
    @erase="signOutClean"
  />
</template>
