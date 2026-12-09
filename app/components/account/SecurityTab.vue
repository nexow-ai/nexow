<script setup lang="ts">
// Settings → Security. The panel lives behind the auth wall, so a session always
// exists here.
//
// Ordered by what actually protects the account, not by what was built first:
//
//   1. Posture      one ring and one next step, so the tab answers "am I safe?"
//                   before it asks anything.
//   2. Sign-in      identity, password, and the second factor — the only control
//                   here that stops a stolen password on its own.
//   3. This device  App Lock: the local threat the cloud password cannot cover.
//   4. Data & AI    where your workspace lives and where your prompts go, which is
//                   the question people actually mean when they open this tab in an
//                   AI app.
//   5. Advanced     the two paid guards, each gated by the SERVER, not by the UI.
//   6. Recovery     undo for anything that replaced this device's data.
//
// Layout: ONE readable column (max-w-3xl), never the wrapping two-column
// .panel-page-sections grid — the sections here have wildly different heights, so
// side by side they left big holes. Each control is an AccountSecurityControl card
// (icon, title, status, one sentence, action on top, explanation folded away).
//
// The old snapshot-sync controls (auto-sync / realtime / secret-sync toggles) are
// gone — replication is continuous and credentialed via the vault.
import { nextTick, onMounted, ref } from 'vue'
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
import type { PostureCheck } from '~/utils/security/securityPosture'

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const mfa = useMfa()
const security = useSecurityCenter()
const { openAuth } = useAuthModal()

// ---- section anchors --------------------------------------------------------
// The posture marks are a map of the page: clicking one scrolls to the control it
// stands for. Plain refs (useTemplateRef breaks mountSuspended in this codebase).
const signInEl = ref<HTMLElement | null>(null)
const deviceEl = ref<HTMLElement | null>(null)
const dataEl = ref<HTMLElement | null>(null)
const advancedEl = ref<HTMLElement | null>(null)

const ANCHORS: Record<PostureCheck['id'], () => HTMLElement | null> = {
  mfa: () => signInEl.value,
  recovery: () => signInEl.value,
  appLock: () => deviceEl.value,
  storage: () => dataEl.value,
  alerts: () => advancedEl.value,
  locationGuard: () => advancedEl.value,
  vaultStepUp: () => advancedEl.value
}

async function focusSection(id: PostureCheck['id']): Promise<void> {
  await nextTick()
  ANCHORS[id]?.()?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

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
  // Two-factor state and the security overview drive most of this tab. Both are
  // also loaded at boot (useMfa by the auth plugin, the overview by the alerts
  // plugin); re-reading on open is what keeps the panel right after a change made
  // on another device.
  await Promise.all([mfa.refresh(), security.load()])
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
  <div class="security-tab mx-auto flex w-full max-w-3xl flex-col gap-8 px-1 pb-6 pt-1">
    <!-- 1 — Where this account stands, and the single most useful next step. -->
    <AccountSecurityPostureCard @focus="focusSection" />

    <!-- 2 — Signing in -->
    <section ref="signInEl" class="flex scroll-mt-2 flex-col gap-3">
      <h2 class="section-heading">
        <UIcon name="i-lucide-log-in" class="size-4 text-muted" />
        {{ t('account.security.sections.signIn') }}
      </h2>

      <AccountSecurityControl
        icon="i-lucide-mail"
        :title="t('account.security.emailLabel')"
      >
        <template #summary>
          <p class="mt-0.5 truncate text-sm text-muted" data-testid="security-email">{{ auth.email.value ?? '' }}</p>
          <p v-if="!auth.hasPassword.value" class="mt-1 flex items-start gap-1.5 text-xs text-dimmed">
            <UIcon name="i-lucide-fingerprint" class="mt-0.5 size-3.5 shrink-0" />
            <span>{{ t('account.security.oauthOnly') }}</span>
          </p>
        </template>
        <template v-if="auth.hasPassword.value" #actions>
          <UButton
            :label="t('account.security.changePassword')"
            icon="i-lucide-key-round"
            color="neutral"
            variant="subtle"
            size="sm"
            @click="openAuth('set-password')"
          />
        </template>
      </AccountSecurityControl>

      <!-- Two-factor authentication -->
      <AccountMfaSection />
    </section>

    <!-- 3 — This device -->
    <section ref="deviceEl" class="flex scroll-mt-2 flex-col gap-3">
      <h2 class="section-heading">
        <UIcon name="i-lucide-monitor-smartphone" class="size-4 text-muted" />
        {{ t('account.security.sections.device') }}
      </h2>
      <AccountAppLockSection />
    </section>

    <!-- 4 — Data & AI -->
    <section ref="dataEl" class="flex scroll-mt-2 flex-col gap-3">
      <h2 class="section-heading">
        <UIcon name="i-lucide-database" class="size-4 text-muted" />
        {{ t('account.security.sections.data') }}
      </h2>
      <AccountSecurityAiKeyCard />
      <!-- Apps the user let in through /docs/oauth/consent (Claude's connector). -->
      <AccountSecurityConnectedApps />
      <!-- Storage mode: cloud (default) vs privacy/local, with the two move flows. -->
      <AccountPrivacySection />
    </section>

    <!-- 5 — Advanced guards (paid, and enforced server-side) -->
    <section ref="advancedEl" class="flex scroll-mt-2 flex-col gap-3">
      <div>
        <h2 class="section-heading">
          <UIcon name="i-lucide-shield-plus" class="size-4 text-muted" />
          {{ t('account.security.sections.advanced') }}
        </h2>
        <p class="mt-1 text-xs leading-relaxed text-dimmed">{{ t('account.security.sections.advancedHint') }}</p>
      </div>
      <AccountSecurityAlertsSection />
      <AccountSecurityLocationGuard />
    </section>

    <!-- 6 — Recovery -->
    <section class="flex flex-col gap-3">
      <h2 class="section-heading">
        <UIcon name="i-lucide-history" class="size-4 text-muted" />
        {{ t('account.security.sections.recovery') }}
      </h2>

      <!-- A previous restore started and never finished — this device may be half-replaced. -->
      <div
        v-if="importTorn"
        class="flex items-start gap-3 rounded-xl border border-error/40 bg-error/5 p-4"
      >
        <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-5 shrink-0 text-error" />
        <div class="min-w-0">
          <p class="text-sm font-semibold text-highlighted">{{ t('account.security.recovery.tornTitle') }}</p>
          <p class="text-sm text-muted">{{ t('account.security.recovery.tornBody') }}</p>
        </div>
      </div>

      <!-- Undo history: everything that replaced this device's data, newest first. -->
      <div
        v-if="recoveries.length"
        class="flex flex-col gap-3 rounded-xl border border-warning/40 bg-warning/5 p-4"
      >
        <div class="flex items-start gap-3">
          <UIcon name="i-lucide-history" class="mt-0.5 size-5 shrink-0 text-warning" />
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold text-highlighted">{{ t('account.security.recovery.title') }}</p>
            <p class="text-sm text-muted">{{ t('account.security.recovery.intro') }}</p>
          </div>
          <UButton
            :label="t('account.security.recovery.dismissAll')"
            color="neutral"
            variant="ghost"
            size="xs"
            :disabled="!!restoring"
            @click="dismissRecovery()"
          />
        </div>

        <ul class="flex flex-col gap-1.5">
          <li
            v-for="s in recoveries"
            :key="s.id"
            class="flex items-center gap-2 rounded-lg border border-default bg-default/50 px-3 py-2"
          >
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium text-highlighted">
                {{ t(`account.security.recovery.reason.${s.reason}`) }}
              </p>
              <p class="truncate text-xs text-muted">
                {{ snapshotTime(s.savedAt) }}<template v-if="snapshotContents(s)"> · {{ snapshotContents(s) }}</template>
              </p>
            </div>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              :disabled="!!restoring"
              :aria-label="t('account.security.recovery.dismiss')"
              @click="dismissRecovery(s.id)"
            />
            <UButton
              :label="restoring === s.id ? t('account.security.recovery.restoring') : t('account.security.recovery.restore')"
              icon="i-lucide-rotate-ccw"
              color="warning"
              variant="subtle"
              size="xs"
              :loading="restoring === s.id"
              :disabled="!!restoring && restoring !== s.id"
              @click="restoreSnapshot(s.id)"
            />
          </li>
        </ul>
      </div>

      <p v-else-if="!importTorn" class="rounded-xl border border-dashed border-default p-4 text-center text-sm text-dimmed">
        {{ t('account.security.recovery.empty') }}
      </p>
    </section>
  </div>
</template>

<style scoped>
.section-heading {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  font-size: 0.9375rem;
  font-weight: 600;
  color: var(--ui-text-highlighted);
}
</style>
