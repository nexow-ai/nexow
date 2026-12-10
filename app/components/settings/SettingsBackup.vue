<script setup lang="ts">
// Backup & restore for the General tab. Exports all local state — generated
// widgets + history, dashboards/workspaces, links, groups, runtime state and
// preferences — to a single JSON file, and restores it. For a local-first app
// with no server this is the only recovery path off one browser profile
// (SCALABILITY_FINDINGS #27). Import REPLACES local data (after a confirm).
//
// Secrets (connector credentials + the BYOK Anthropic key) are stored encrypted at
// rest (deviceVault), but the device key is non-portable — so when the user opts to
// include secrets, the export re-encrypts them under a PASSPHRASE they choose
// (app/backup/passphrase.ts). A restore of such a file prompts for that passphrase.
import { exportBundle, parseBundle, importBundle, type BackupBundle } from '~/backup'
import { saveRecoverySnapshot, summarize } from '~/backup/recovery'
import {
  sealBundleWithPassphrase,
  openBundleWithPassphrase,
  WRONG_PASSPHRASE
} from '~/backup/passphrase'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { saveFile } = useFilePicker()
const { launchedFile, claimLaunchedFile } = useLaunchedFile()

const includeSecrets = ref(false)
const passphrase = ref('')
const passphrase2 = ref('')
const busy = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const confirmOpen = ref(false)
const importPassphrase = ref('')
const importError = ref('')
// shallowRef, NOT ref: a ref deep-wraps the parsed bundle in a reactive Proxy, and
// IndexedDB's structured clone throws "could not be cloned" on a Proxy (its
// [[ProxyTarget]]/[[ProxyHandler]] internal slots). shallowRef keeps the raw parsed
// object so importBundle → importWidgetDb.put() gets plain, cloneable records.
const pending = shallowRef<BackupBundle | null>(null)

const passMismatch = computed(
  () => includeSecrets.value && passphrase.value.length > 0 && passphrase.value !== passphrase2.value
)
// With secrets included, a passphrase is mandatory and must be confirmed — a typo
// would make the backup permanently unrecoverable.
const exportDisabled = computed(
  () => busy.value || (includeSecrets.value && (passphrase.value.length === 0 || passphrase.value !== passphrase2.value))
)
const importSealed = computed(() => !!pending.value?.secretsEnc)

async function exportNow() {
  if (exportDisabled.value) return
  busy.value = true
  try {
    let bundle = await exportBundle({ includeSecrets: includeSecrets.value })
    if (includeSecrets.value) bundle = await sealBundleWithPassphrase(bundle, passphrase.value)
    const text = JSON.stringify(bundle, null, 2)
    const stamp = new Date(bundle.exportedAt).toISOString().slice(0, 10)
    // Real Save dialog where the browser has one (desktop Chromium), plain
    // download everywhere else — see useFilePicker. A backup the user can put
    // where they keep backups is worth more than one that lands in Downloads.
    const outcome = await saveFile(text, {
      suggestedName: `nexow-backup-${stamp}.json`,
      mimeType: 'application/json',
      extensions: ['.json'],
      pickerId: 'nexow-backup'
    })
    // Cancelling the dialog is a decision, not an error — and the passphrase
    // stays put so the user can hit Export again without retyping it.
    if (outcome === 'cancelled') return
    if (outcome === 'failed') throw new Error(t('settings.general.backup.exportFailed'))
    passphrase.value = ''
    passphrase2.value = ''
    notify({ level: 'success', title: t('settings.general.backup.exported') })
  } catch (err) {
    notify({
      level: 'error',
      title: t('settings.general.backup.exportFailed'),
      description: err instanceof Error ? err.message : String(err)
    })
  } finally {
    busy.value = false
  }
}

function pickFile() {
  fileInput.value?.click()
}

async function onFile(e: Event) {
  const input = e.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = '' // allow re-picking the same file later
  if (!file) return
  try {
    const text = await file.text()
    pending.value = parseBundle(text)
    importPassphrase.value = ''
    importError.value = ''
    confirmOpen.value = true
  } catch (err) {
    notify({
      level: 'error',
      title: t('settings.general.backup.importFailed'),
      description: err instanceof Error ? err.message : String(err)
    })
  }
}

// "Open with Nexow" on a backup file (manifest file_handlers → the launch
// plugin) lands here: same confirm dialog as picking it by hand, so the restore
// still costs a deliberate second click. Watched rather than read once, because
// the OS can hand us a file while this tab is already open.
watch(launchedFile, () => {
  const file = claimLaunchedFile('backup')
  if (!file) return
  try {
    pending.value = parseBundle(file.text)
    importPassphrase.value = ''
    importError.value = ''
    confirmOpen.value = true
  } catch (err) {
    notify({
      level: 'error',
      title: t('settings.general.backup.importFailed'),
      description: err instanceof Error ? err.message : String(err)
    })
  }
}, { immediate: true })

async function confirmImport() {
  if (!pending.value) return
  if (importSealed.value && importPassphrase.value.length === 0) return
  busy.value = true
  importError.value = ''
  try {
    let toImport = pending.value
    if (toImport.secretsEnc) {
      try {
        toImport = await openBundleWithPassphrase(toImport, importPassphrase.value)
      } catch (e) {
        // Keep the modal open so the user can retry the passphrase.
        busy.value = false
        importError.value =
          e instanceof Error && e.message === WRONG_PASSPHRASE
            ? t('settings.general.backup.wrongPassphrase')
            : e instanceof Error
              ? e.message
              : String(e)
        return
      }
    }
    // Restoring a backup REPLACES this device wholesale, and until now it was the one
    // destructive action with no way back — pick the wrong file and the current workspace was
    // simply gone. Stash it first, exactly like a cloud pull does, so it's one click to undo
    // from Account → Security. If the stash fails there is no safety net, so don't restore.
    const current = await exportBundle({ includeSecrets: true })
    const has = summarize(current)
    if (has.widgets || has.library || has.groups || has.connections) {
      const saved = await saveRecoverySnapshot(current, 'import')
      if (!saved) throw new Error(t('settings.general.backup.noRecoveryRoom'))
    }
    await importBundle(toImport)
    // Reload so every useState singleton re-reads the restored storage.
    if (import.meta.client) location.reload()
  } catch (err) {
    busy.value = false
    confirmOpen.value = false
    notify({
      level: 'error',
      title: t('settings.general.backup.importFailed'),
      description: err instanceof Error ? err.message : String(err)
    })
  }
}
</script>

<template>
  <section class="flex flex-col gap-2">
    <h3 class="settings-heading">
      <UIcon name="i-lucide-archive" class="size-4 text-muted" />
      {{ $t('settings.general.backup.title') }}
    </h3>
    <div class="settings-card flex flex-col gap-3 px-4 py-3">
      <p class="text-sm text-muted">{{ $t('settings.general.backup.hint') }}</p>

      <UCheckbox v-model="includeSecrets" size="sm" :label="$t('settings.general.backup.includeSecrets')" />
      <template v-if="includeSecrets">
        <p class="-mt-1 text-xs text-warning">{{ $t('settings.general.backup.includeSecretsWarn') }}</p>
        <UInput
          v-model="passphrase"
          type="password"
          size="sm"
          autocomplete="new-password"
          :placeholder="$t('settings.general.backup.passphrasePlaceholder')"
        />
        <UInput
          v-model="passphrase2"
          type="password"
          size="sm"
          autocomplete="new-password"
          :placeholder="$t('settings.general.backup.passphraseConfirmPlaceholder')"
        />
        <p v-if="passMismatch" class="-mt-1 text-xs text-error">{{ $t('settings.general.backup.passphraseMismatch') }}</p>
        <p v-else class="-mt-1 text-xs text-dimmed">{{ $t('settings.general.backup.passphraseHint') }}</p>
      </template>

      <div class="flex flex-wrap items-center gap-2">
        <UButton
          :label="$t('settings.general.backup.export')"
          icon="i-lucide-download"
          size="sm"
          color="primary"
          variant="solid"
          :loading="busy"
          :disabled="exportDisabled"
          @click="exportNow"
        />
        <UButton
          :label="$t('settings.general.backup.import')"
          icon="i-lucide-upload"
          size="sm"
          color="neutral"
          variant="outline"
          :disabled="busy"
          @click="pickFile"
        />
        <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="onFile">
      </div>
    </div>

    <UiModal v-model:open="confirmOpen" :title="$t('settings.general.backup.confirmTitle')">
      <template #body>
        <div class="flex flex-col gap-2">
          <p class="text-sm text-default">{{ $t('settings.general.backup.confirmBody') }}</p>
          <p v-if="pending && !pending.includesSecrets" class="text-xs text-muted">
            {{ $t('settings.general.backup.confirmNoSecrets') }}
          </p>
          <template v-if="importSealed">
            <p class="text-xs text-muted">{{ $t('settings.general.backup.importPassphrasePrompt') }}</p>
            <UInput
              v-model="importPassphrase"
              type="password"
              size="sm"
              autocomplete="off"
              :placeholder="$t('settings.general.backup.importPassphrasePlaceholder')"
              @keydown.enter="confirmImport"
            />
            <p v-if="importError" class="text-xs text-error">{{ importError }}</p>
          </template>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="$t('settings.general.backup.cancel')" color="neutral" variant="ghost" size="sm" :disabled="busy" @click="confirmOpen = false" />
          <UButton
            :label="$t('settings.general.backup.replaceConfirm')"
            color="error"
            size="sm"
            :loading="busy"
            :disabled="importSealed && importPassphrase.length === 0"
            @click="confirmImport"
          />
        </div>
      </template>
    </UiModal>
  </section>
</template>
