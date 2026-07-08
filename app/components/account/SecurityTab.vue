<script setup lang="ts">
// Account → Security. Signed out: a prompt to sign in. Signed in: account email,
// change/set password, and the cloud-sync controls.
const { t } = useI18n()
const auth = useAuth()
const { openAuth } = useAuthModal()
const sync = useSync()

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
  if (sync.hasPendingChanges.value) return t('account.security.sync.pending')
  if (!sync.lastSyncedAt.value) return t('account.security.sync.neverSynced')
  return t('account.security.sync.lastSynced', { time: new Date(sync.lastSyncedAt.value).toLocaleString() })
})

// Explicit "Save to cloud" with a small confirm popover before pushing. Shown whenever
// this device has un-synced local changes — the primary way to push when auto-sync is
// off, and a one-click "save now" shortcut when it's on.
const saveOpen = ref(false)
async function confirmSave() {
  saveOpen.value = false
  await sync.pushNow()
}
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
      <UButton
        :label="$t('account.security.changePassword')"
        icon="i-lucide-key-round"
        color="neutral"
        variant="subtle"
        size="xs"
        @click="openAuth('set-password')"
      />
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
        <span
          class="flex items-center gap-1 text-[11px]"
          :class="sync.hasPendingChanges.value ? 'text-warning' : 'text-dimmed'"
        >
          <UIcon
            v-if="sync.hasPendingChanges.value"
            name="i-lucide-cloud-alert"
            class="size-3"
          />
          {{ lastSyncedLabel }}
        </span>
        <div class="flex items-center gap-1.5">
          <!-- Save to cloud: a small confirmation popover before pushing this device's
               changes. Only offered when there's actually something un-synced to save. -->
          <UPopover v-if="sync.hasPendingChanges.value" v-model:open="saveOpen" :content="{ side: 'top', align: 'end' }">
            <UButton
              :label="$t('account.security.sync.save')"
              icon="i-lucide-cloud-upload"
              color="primary"
              variant="subtle"
              size="3xs"
              :loading="sync.status.value === 'syncing'"
            />
            <template #content>
              <div class="flex w-60 flex-col gap-2 p-3">
                <p class="text-xs font-medium text-highlighted">{{ $t('account.security.sync.saveConfirmTitle') }}</p>
                <p class="text-[11px] text-dimmed">{{ $t('account.security.sync.saveConfirmBody') }}</p>
                <div class="flex items-center justify-end gap-2 pt-0.5">
                  <UButton
                    :label="$t('account.security.sync.saveCancel')"
                    color="neutral"
                    variant="ghost"
                    size="3xs"
                    @click="saveOpen = false"
                  />
                  <UButton
                    :label="$t('account.security.sync.saveConfirm')"
                    icon="i-lucide-cloud-upload"
                    color="primary"
                    size="3xs"
                    @click="confirmSave"
                  />
                </div>
              </div>
            </template>
          </UPopover>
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
