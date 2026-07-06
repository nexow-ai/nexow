<script setup lang="ts">
// Backup & restore for the General tab. Exports all local state — generated
// widgets + history, dashboards/workspaces, links, groups, runtime state and
// preferences — to a single JSON file, and restores it. For a local-first app
// with no server this is the only recovery path off one browser profile
// (SCALABILITY_FINDINGS #27). Import REPLACES local data (after a confirm).
import { exportBundle, parseBundle, importBundle, type BackupBundle } from '~/backup'
import { notify } from '~/utils/notify'

const { t } = useI18n()

const includeSecrets = ref(false)
const busy = ref(false)
const fileInput = ref<HTMLInputElement | null>(null)

const confirmOpen = ref(false)
// shallowRef, NOT ref: a ref deep-wraps the parsed bundle in a reactive Proxy, and
// IndexedDB's structured clone throws "could not be cloned" on a Proxy (its
// [[ProxyTarget]]/[[ProxyHandler]] internal slots). shallowRef keeps the raw parsed
// object so importBundle → importWidgetDb.put() gets plain, cloneable records.
const pending = shallowRef<BackupBundle | null>(null)

async function exportNow() {
  busy.value = true
  try {
    const bundle = await exportBundle({ includeSecrets: includeSecrets.value })
    const text = JSON.stringify(bundle, null, 2)
    const stamp = new Date(bundle.exportedAt).toISOString().slice(0, 10)
    const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }))
    const a = document.createElement('a')
    a.href = url
    a.download = `nexow-backup-${stamp}.json`
    a.click()
    URL.revokeObjectURL(url)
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
    confirmOpen.value = true
  } catch (err) {
    notify({
      level: 'error',
      title: t('settings.general.backup.importFailed'),
      description: err instanceof Error ? err.message : String(err)
    })
  }
}

async function confirmImport() {
  if (!pending.value) return
  busy.value = true
  try {
    await importBundle(pending.value)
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
  <section class="mb-3">
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('settings.general.backup.title') }}</div>
    <div class="flex flex-col gap-2 px-1">
      <p class="text-xs text-dimmed">{{ $t('settings.general.backup.hint') }}</p>

      <UCheckbox v-model="includeSecrets" size="xs" :label="$t('settings.general.backup.includeSecrets')" />
      <p v-if="includeSecrets" class="-mt-1 text-xs text-warning">{{ $t('settings.general.backup.includeSecretsWarn') }}</p>

      <div class="flex flex-wrap items-center gap-1">
        <UButton
          :label="$t('settings.general.backup.export')"
          icon="i-lucide-download"
          size="xs"
          color="primary"
          variant="solid"
          :loading="busy"
          @click="exportNow"
        />
        <UButton
          :label="$t('settings.general.backup.import')"
          icon="i-lucide-upload"
          size="xs"
          color="neutral"
          variant="subtle"
          :disabled="busy"
          @click="pickFile"
        />
        <input ref="fileInput" type="file" accept="application/json,.json" class="hidden" @change="onFile">
      </div>
    </div>

    <UModal v-model:open="confirmOpen" :title="$t('settings.general.backup.confirmTitle')">
      <template #body>
        <div class="flex flex-col gap-2">
          <p class="text-sm text-default">{{ $t('settings.general.backup.confirmBody') }}</p>
          <p v-if="pending && !pending.includesSecrets" class="text-xs text-muted">
            {{ $t('settings.general.backup.confirmNoSecrets') }}
          </p>
        </div>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="$t('settings.general.backup.cancel')" color="neutral" variant="ghost" size="sm" :disabled="busy" @click="confirmOpen = false" />
          <UButton :label="$t('settings.general.backup.replaceConfirm')" color="error" size="sm" :loading="busy" @click="confirmImport" />
        </div>
      </template>
    </UModal>
  </section>
</template>
