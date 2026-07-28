<script setup lang="ts">
// Account → Security. The panel lives behind the auth wall, so a session always
// exists here: storage mode (privacy section), account identity + change-password,
// and the recovery history (undo for anything that replaced this device's data).
// The old snapshot-sync controls (auto-sync / realtime / secret-sync toggles) are
// gone — replication is continuous and credentialed via the vault.
import { onMounted, ref } from 'vue'
import { importBundle, exportBundle, wasImportTorn, clearImportTornMarker } from '~/backup'
import { isCloudMode } from '~/sync/mode'
import { flushOutbox } from '~/sync/outbox'
import {
  listRecoverySnapshots,
  openRecoveryBundle,
  saveRecoverySnapshot,
  clearRecoverySnapshot,
  type RecoverySnapshot
} from '~/backup/recovery'
import { bundleHasContent } from '~/sync'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { openAuth } = useAuthModal()

// ---- recovery history (reads app/backup/recovery.ts directly) ---------------

const recoveries = ref<RecoverySnapshot[]>([])
const importTorn = ref(false)
const restoring = ref<string | null>(null)

async function refreshRecoveries(): Promise<void> {
  recoveries.value = await listRecoverySnapshots()
}

onMounted(async () => {
  importTorn.value = wasImportTorn()
  await refreshRecoveries()
})

function snapshotTime(savedAt: number): string {
  return new Date(savedAt).toLocaleString()
}

/** "3 widgets · 1 connection" — what you'd actually get back. */
function snapshotContents(s: RecoverySnapshot): string {
  const parts: string[] = []
  const { widgets, library, groups, connections } = s.summary
  if (widgets) parts.push(t('account.security.recovery.counts.widgets', widgets))
  if (library) parts.push(t('account.security.recovery.counts.library', library))
  if (groups) parts.push(t('account.security.recovery.counts.groups', groups))
  if (connections) parts.push(t('account.security.recovery.counts.connections', connections))
  return parts.join(' · ')
}

/**
 * Undo something that replaced this device's data: restore the chosen snapshot over
 * local state, then reload so the in-memory singletons re-read storage. What gets
 * replaced is itself stashed first ('revert'), so a wrong restore stays undoable.
 * Only the restored snapshot is consumed; the rest of the history stays.
 */
async function restoreSnapshot(id: string): Promise<void> {
  const snap = recoveries.value.find((s) => s.id === id)
  if (!snap || restoring.value) return
  restoring.value = id
  try {
    const current = await exportBundle({ includeSecrets: true })
    if (bundleHasContent(current)) {
      // A failed safety copy aborts the destructive restore (invariant).
      if (!(await saveRecoverySnapshot(current, 'revert'))) {
        throw new Error(t('account.security.recovery.stashFailed'))
      }
    }
    await importBundle(await openRecoveryBundle(snap))
    if (isCloudMode()) {
      // The cloud-mode import only QUEUED upserts; the reload below would abort the
      // debounce timers and re-hydrate the pre-restore rows, silently losing the
      // restore (with the snapshot already consumed). Deliver first; a failed
      // delivery aborts with the snapshot kept.
      if (!(await flushOutbox())) {
        throw new Error(t('account.security.recovery.flushFailed'))
      }
    }
    await clearRecoverySnapshot(snap.id)
    clearImportTornMarker()
    importTorn.value = false
    if (import.meta.client) window.location.reload()
  } catch (e) {
    notify({
      level: 'error',
      title: t('account.security.recovery.restore'),
      description: e instanceof Error ? e.message : String(e)
    })
    restoring.value = null
  }
}

/** Discard one snapshot by id, or the whole history when called with none. */
async function dismissRecovery(id?: string): Promise<void> {
  await clearRecoverySnapshot(id)
  await refreshRecoveries()
  if (!recoveries.value.length) {
    clearImportTornMarker()
    importTorn.value = false
  }
}
</script>

<template>
  <div class="flex flex-col gap-4">
    <!-- Storage mode: cloud (default) vs privacy/local, with the two move flows. -->
    <AccountPrivacySection />

    <!-- App Lock: the device-level 4-digit PIN glass over the whole app. -->
    <AccountAppLockSection />

    <!-- A previous restore started and never finished — this device may be half-replaced. -->
    <div
      v-if="importTorn"
      class="flex items-start gap-2 rounded-md border border-error/40 bg-error/5 p-3"
    >
      <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-error" />
      <div class="min-w-0">
        <p class="text-xs font-medium text-highlighted">{{ t('account.security.recovery.tornTitle') }}</p>
        <p class="text-[11px] text-dimmed">{{ t('account.security.recovery.tornBody') }}</p>
      </div>
    </div>

    <!-- Undo history: everything that replaced this device's data, newest first. -->
    <div
      v-if="recoveries.length"
      class="flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/5 p-3"
    >
      <div class="flex items-start gap-2">
        <UIcon name="i-lucide-history" class="mt-0.5 size-4 shrink-0 text-warning" />
        <div class="min-w-0 flex-1">
          <p class="text-xs font-medium text-highlighted">{{ t('account.security.recovery.title') }}</p>
          <p class="text-[11px] text-dimmed">{{ t('account.security.recovery.intro') }}</p>
        </div>
        <UButton
          :label="t('account.security.recovery.dismissAll')"
          color="neutral"
          variant="ghost"
          size="3xs"
          :disabled="!!restoring"
          @click="dismissRecovery()"
        />
      </div>

      <ul class="flex flex-col gap-1.5">
        <li
          v-for="s in recoveries"
          :key="s.id"
          class="flex items-center gap-2 rounded-md border border-default bg-default/50 p-2"
        >
          <div class="min-w-0 flex-1">
            <p class="truncate text-[11px] font-medium text-highlighted">
              {{ t(`account.security.recovery.reason.${s.reason}`) }}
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
            :aria-label="t('account.security.recovery.dismiss')"
            @click="dismissRecovery(s.id)"
          />
          <UButton
            :label="restoring === s.id ? t('account.security.recovery.restoring') : t('account.security.recovery.restore')"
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
      <UFormField :label="t('account.security.emailLabel')">
        <UInput :model-value="auth.email.value ?? ''" readonly size="sm" class="w-full" />
      </UFormField>
      <UButton
        :label="t('account.security.changePassword')"
        icon="i-lucide-key-round"
        color="neutral"
        variant="subtle"
        size="xs"
        @click="openAuth('set-password')"
      />
    </section>
  </div>
</template>
