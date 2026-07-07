<script setup lang="ts">
// Account → Security. Signed out: a prompt to sign in. Signed in: account email,
// change/set password, sign out, and the cloud-sync controls.
import { notify } from '~/utils/notify'
import { wipeLocalData } from '~/backup'

const { t } = useI18n()
const auth = useAuth()
const { openAuth } = useAuthModal()
const sync = useSync()

const signingOut = ref(false)

// Turning credential sync on/off is consequential — ON uploads the user's API keys and
// connector credentials to the cloud; OFF stops future snapshots from carrying them —
// so gate the toggle behind an explicit confirmation with a warning rather than a bare
// switch. The switch stays controlled by the ref, so cancelling leaves it untouched.
const secretsConfirmOpen = ref(false)
const pendingSecrets = ref(false)

function requestSecretsToggle(next: boolean) {
  pendingSecrets.value = next
  secretsConfirmOpen.value = true
}
function confirmSecretsToggle() {
  sync.syncSecrets.value = pendingSecrets.value
}

const secretsConfirm = computed(() =>
  pendingSecrets.value
    ? {
        title: t('account.security.sync.secretsConfirm.onTitle'),
        description: t('account.security.sync.secretsConfirm.onBody'),
        confirmLabel: t('account.security.sync.secretsConfirm.onConfirm'),
        confirmColor: 'warning' as const,
        confirmIcon: 'i-lucide-cloud-upload'
      }
    : {
        title: t('account.security.sync.secretsConfirm.offTitle'),
        description: t('account.security.sync.secretsConfirm.offBody'),
        confirmLabel: t('account.security.sync.secretsConfirm.offConfirm'),
        confirmColor: 'neutral' as const,
        confirmIcon: 'i-lucide-cloud-off'
      }
)

// Sign-out routes through a choice modal: keep this device's data (safe default) or
// erase it (shared/public computer). A plain sign-out never wipes on its own.
const signOutOpen = ref(false)

function requestSignOut() {
  signOutOpen.value = true
}

/** Keep local data — just drop the session. */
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

/** Remove this device's data — sign out, wipe all local Nexow state, then reload so
 *  the app boots pristine. Cloud data (if the user synced) is untouched. */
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

// Reversible-adopt: if the last pull replaced this device's data, offer to restore it.
const restoring = ref(false)
const recoveryTime = computed(() =>
  sync.recovery.value ? new Date(sync.recovery.value.savedAt).toLocaleString() : ''
)
async function restorePrevious() {
  restoring.value = true
  await sync.restoreRecovery() // reloads on success
  restoring.value = false
}

const lastSyncedLabel = computed(() => {
  if (sync.status.value === 'syncing') return t('account.security.sync.syncing')
  if (sync.status.value === 'error') return t('account.security.sync.error')
  if (!sync.lastSyncedAt.value) return t('account.security.sync.neverSynced')
  return t('account.security.sync.lastSynced', { time: new Date(sync.lastSyncedAt.value).toLocaleString() })
})
</script>

<template>
  <!-- Signed out -->
  <div v-if="!auth.isAuthenticated.value" class="flex flex-col items-center justify-center gap-3 p-6 text-center">
    <UIcon name="i-lucide-shield" class="size-8 text-dimmed" />
    <p class="text-sm text-muted">{{ $t('account.security.signInPrompt') }}</p>
    <UButton :label="$t('account.signIn')" icon="i-lucide-log-in" color="primary" size="sm" @click="openAuth('email')" />
  </div>

  <!-- Signed in -->
  <div v-else class="flex flex-col gap-4">
    <!-- Reversible-adopt banner: the last pull replaced this device's data → offer undo -->
    <div
      v-if="sync.recovery.value"
      class="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
    >
      <div class="flex items-start gap-2">
        <UIcon name="i-lucide-history" class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0">
          <p class="text-xs font-medium text-highlighted">{{ $t('account.security.recovery.title') }}</p>
          <p class="text-[11px] text-dimmed">{{ $t('account.security.recovery.body', { time: recoveryTime }) }}</p>
        </div>
      </div>
      <div class="flex items-center justify-end gap-2">
        <UButton
          :label="$t('account.security.recovery.dismiss')"
          color="neutral"
          variant="ghost"
          size="3xs"
          :disabled="restoring"
          @click="sync.dismissRecovery()"
        />
        <UButton
          :label="restoring ? $t('account.security.recovery.restoring') : $t('account.security.recovery.restore')"
          icon="i-lucide-rotate-ccw"
          color="warning"
          variant="subtle"
          size="3xs"
          :loading="restoring"
          @click="restorePrevious"
        />
      </div>
    </div>

    <!-- Identity -->
    <section class="flex flex-col gap-2">
      <UFormField :label="$t('account.security.emailLabel')">
        <UInput :model-value="auth.email.value ?? ''" readonly size="sm" class="w-full" />
      </UFormField>
      <div class="flex items-center gap-2">
        <UButton
          :label="$t('account.security.changePassword')"
          icon="i-lucide-key-round"
          color="neutral"
          variant="subtle"
          size="xs"
          @click="openAuth('set-password')"
        />
        <UButton
          :label="$t('account.security.signOut')"
          icon="i-lucide-log-out"
          color="neutral"
          variant="subtle"
          size="xs"
          :loading="signingOut"
          @click="requestSignOut"
        />
      </div>
    </section>

    <!-- Cloud sync -->
    <section class="flex flex-col gap-2 border-t border-default pt-3">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-refresh-cw" class="size-3.5 text-muted" />
        <span class="text-xs font-medium text-muted">{{ $t('account.security.sync.title') }}</span>
      </div>
      <p class="text-xs text-dimmed">{{ $t('account.security.sync.description') }}</p>

      <div class="flex items-center justify-between gap-2 pt-1">
        <span class="text-xs text-highlighted">{{ $t('account.security.sync.auto') }}</span>
        <USwitch v-model="sync.autoSync.value" size="sm" />
      </div>

      <div class="flex items-start justify-between gap-2">
        <div class="min-w-0">
          <span class="text-xs text-highlighted">{{ $t('account.security.sync.secrets') }}</span>
          <p class="text-[11px] text-dimmed">{{ $t('account.security.sync.secretsHint') }}</p>
        </div>
        <USwitch
          :model-value="sync.syncSecrets.value"
          size="sm"
          class="mt-0.5 shrink-0"
          @update:model-value="requestSecretsToggle"
        />
      </div>

      <div class="flex items-center justify-between gap-2 pt-1">
        <span class="text-[11px] text-dimmed">{{ lastSyncedLabel }}</span>
        <UButton
          :label="$t('account.security.sync.now')"
          icon="i-lucide-refresh-cw"
          color="neutral"
          variant="subtle"
          size="3xs"
          :loading="sync.status.value === 'syncing'"
          @click="sync.syncNow()"
        />
      </div>
    </section>

    <!-- Confirm turning credential sync on/off (uploads / stops uploading keys) -->
    <UiConfirmModal
      v-model:open="secretsConfirmOpen"
      :title="secretsConfirm.title"
      :description="secretsConfirm.description"
      :confirm-label="secretsConfirm.confirmLabel"
      :confirm-color="secretsConfirm.confirmColor"
      :confirm-icon="secretsConfirm.confirmIcon"
      :cancel-label="$t('account.security.sync.secretsConfirm.cancel')"
      @confirm="confirmSecretsToggle"
    />

    <!-- Sign out: keep or remove this device's local data -->
    <AccountSignOutModal
      v-model:open="signOutOpen"
      :busy="signingOut"
      @keep="signOutKeep"
      @clear="signOutClear"
    />
  </div>
</template>
