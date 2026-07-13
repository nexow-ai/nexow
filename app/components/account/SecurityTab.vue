<script setup lang="ts">
// Account → Security. Signed out: the same sign-in benefits pitch as Profile.
// Signed in: account email, change/set password, and the cloud-sync controls.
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

// Reversible-adopt: anything that REPLACED this device's data (a pull, a merge, an account
// switch away from signed-out work, a backup restore) left a snapshot behind. We keep a
// bounded history rather than one slot, so an undo can't be clobbered by unrelated activity —
// list them all and let the user pick.
const restoring = ref<string | null>(null)

function snapshotTime(savedAt: number): string {
  return new Date(savedAt).toLocaleString()
}

/** "3 widgets · 1 connection" — what you'd actually get back. */
function snapshotContents(s: (typeof sync.recoveries.value)[number]): string {
  const parts: string[] = []
  const { widgets, library, groups, connections } = s.summary
  if (widgets) parts.push(t('account.security.recovery.counts.widgets', widgets))
  if (library) parts.push(t('account.security.recovery.counts.library', library))
  if (groups) parts.push(t('account.security.recovery.counts.groups', groups))
  if (connections) parts.push(t('account.security.recovery.counts.connections', connections))
  return parts.join(' · ')
}

async function restoreSnapshot(id: string) {
  restoring.value = id
  await sync.restoreRecovery(id) // reloads on success
  restoring.value = null
}

const lastSyncedLabel = computed(() => {
  if (sync.status.value === 'syncing') return t('account.security.sync.syncing')
  if (sync.status.value === 'error') return t('account.security.sync.error')
  if (sync.hasPendingChanges.value) return t('account.security.sync.pending')
  if (!sync.lastSyncedAt.value) return t('account.security.sync.neverSynced')
  return t('account.security.sync.lastSynced', { time: new Date(sync.lastSyncedAt.value).toLocaleString() })
})
</script>

<template>
  <!-- Signed out -->
  <AccountSignInBenefits v-if="!auth.isAuthenticated.value" compact class="p-1" />

  <!-- Signed in -->
  <div v-else class="flex flex-col gap-4">
    <!-- A previous restore started and never finished — this device may be half-replaced. -->
    <div
      v-if="sync.importTorn.value"
      class="flex items-start gap-2 rounded-md border border-error/40 bg-error/5 p-3"
    >
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-error" />
      <div class="min-w-0">
        <p class="text-xs font-medium text-highlighted">{{ $t('account.security.recovery.tornTitle') }}</p>
        <p class="text-[11px] text-dimmed">{{ $t('account.security.recovery.tornBody') }}</p>
      </div>
    </div>

    <!-- Undo history: everything that replaced this device's data, newest first. -->
    <div
      v-if="sync.recoveries.value.length"
      class="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
    >
      <div class="flex items-start gap-2">
        <UIcon name="i-lucide-history" class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0 flex-1">
          <p class="text-xs font-medium text-highlighted">{{ $t('account.security.recovery.title') }}</p>
          <p class="text-[11px] text-dimmed">{{ $t('account.security.recovery.intro') }}</p>
        </div>
        <UButton
          :label="$t('account.security.recovery.dismissAll')"
          color="neutral"
          variant="ghost"
          size="3xs"
          :disabled="!!restoring"
          @click="sync.dismissRecovery()"
        />
      </div>

      <ul class="flex flex-col gap-1.5">
        <li
          v-for="s in sync.recoveries.value"
          :key="s.id"
          class="flex items-center gap-2 rounded-md border border-default bg-default/50 p-2"
        >
          <div class="min-w-0 flex-1">
            <p class="truncate text-[11px] font-medium text-highlighted">
              {{ $t(`account.security.recovery.reason.${s.reason}`) }}
            </p>
            <p class="truncate text-[11px] text-dimmed">
              {{ snapshotTime(s.savedAt) }}<template v-if="snapshotContents(s)"> · {{ snapshotContents(s) }}</template>
            </p>
          </div>
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="3xs"
            :disabled="!!restoring"
            :aria-label="$t('account.security.recovery.dismiss')"
            @click="sync.dismissRecovery(s.id)"
          />
          <UButton
            :label="restoring === s.id ? $t('account.security.recovery.restoring') : $t('account.security.recovery.restore')"
            icon="i-lucide-rotate-ccw"
            color="warning"
            variant="subtle"
            size="3xs"
            :loading="restoring === s.id"
            :disabled="!!restoring && restoring !== s.id"
            @click="restoreSnapshot(s.id)"
          />
        </li>
      </ul>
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

      <div class="flex items-start justify-between gap-2 pt-1">
        <div class="min-w-0">
          <span class="text-xs text-highlighted">{{ $t('account.security.sync.realtime') }}</span>
          <p class="text-[11px] text-dimmed">{{ $t('account.security.sync.realtimeHint') }}</p>
        </div>
        <USwitch v-model="sync.realtime.value" size="sm" class="mt-0.5 shrink-0" />
      </div>

      <div class="flex items-center justify-between gap-2">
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
        <!-- Saving/pulling now lives on the header's cloud button (always in reach); the
             Security tab only shows status + the sync preferences. -->
        <span class="flex items-center gap-1 text-[11px] text-dimmed">
          <UIcon name="i-lucide-cloud" class="size-3" />
          {{ $t('account.security.sync.headerHint') }}
        </span>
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
