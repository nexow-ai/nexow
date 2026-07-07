<script setup lang="ts">
// Account → Security. Signed out: a prompt to sign in. Signed in: account email,
// change/set password, sign out, and the cloud-sync controls.
import { notify } from '~/utils/notify'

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

async function signOut() {
  signingOut.value = true
  await auth.signOut()
  signingOut.value = false
  notify({ level: 'success', title: t('account.security.signOut') })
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
          @click="signOut"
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
  </div>
</template>
