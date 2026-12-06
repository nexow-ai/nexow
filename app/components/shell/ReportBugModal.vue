<script setup lang="ts">
// Bug-report modal shared app-wide (Settings button + context menu footer).
// POSTs to /api/community/report; diagnostics are only attached when opted in.
import type { FormError, FormSubmitEvent } from '@nuxt/ui'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const { public: { appVersion } } = useRuntimeConfig()
const { open } = useReportBugModal()

const busy = ref(false)
const form = useTemplateRef('form')

type ReportState = { title: string, description: string, includeDiagnostics: boolean }
const state = reactive<ReportState>({ title: '', description: '', includeDiagnostics: true })

function reset() {
  state.title = ''
  state.description = ''
  state.includeDiagnostics = true
}

watch(open, (isOpen) => { if (isOpen) reset() })

function validate(s: Partial<ReportState>): FormError[] {
  const errors: FormError[] = []
  if (!String(s.title ?? '').trim()) errors.push({ name: 'title', message: t('settings.general.report.titleRequired') })
  if (!String(s.description ?? '').trim()) errors.push({ name: 'description', message: t('settings.general.report.descriptionRequired') })
  return errors
}

function diagnostics(): string {
  const ua = import.meta.client ? navigator.userAgent : ''
  const url = import.meta.client ? location.href : ''
  return [
    ua ? `Browser: ${ua}` : '',
    url ? `URL: ${url}` : ''
  ].filter(Boolean).join('\n')
}

async function onSubmit(_event: FormSubmitEvent<ReportState>) {
  busy.value = true
  try {
    await $fetch<unknown>('/api/community/report', {
      method: 'POST',
      body: {
        title: state.title.trim(),
        description: state.description.trim(),
        version: appVersion,
        diagnostics: state.includeDiagnostics ? diagnostics() : null
      }
    })
    notify({ level: 'success', title: t('settings.general.report.sent') })
    open.value = false
  } catch (err) {
    notify({
      level: 'error',
      title: t('settings.general.report.failed'),
      description: err instanceof Error ? err.message : String(err)
    })
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <UiModal v-model:open="open" :title="$t('settings.general.report.modalTitle')" :description="$t('settings.general.report.modalDescription')">
    <template #body>
      <UForm ref="form" :state="state" :validate="validate" class="flex flex-col gap-3" @submit="onSubmit">
        <UFormField :label="$t('settings.general.report.fieldTitle')" name="title" required>
          <UInput
            v-model="state.title"
            :placeholder="$t('settings.general.report.fieldTitlePlaceholder')"
            size="sm"
            class="w-full"
          />
        </UFormField>

        <UFormField :label="$t('settings.general.report.fieldDescription')" name="description" required>
          <UTextarea
            v-model="state.description"
            :rows="6"
            :placeholder="$t('settings.general.report.fieldDescriptionPlaceholder')"
            size="sm"
            class="w-full"
            autoresize
          />
        </UFormField>

        <UCheckbox
          v-model="state.includeDiagnostics"
          size="xs"
          :label="$t('settings.general.report.includeDiagnostics')"
        />
        <p class="-mt-1 text-xs text-dimmed">{{ $t('settings.general.report.includeDiagnosticsHint') }}</p>

        <p class="flex items-center gap-1.5 border-t border-default pt-2 text-xs text-dimmed">
          <UIcon name="i-lucide-tag" class="size-3.5" />
          {{ $t('settings.general.report.version') }}: <span class="font-mono">v{{ appVersion }}</span>
        </p>
      </UForm>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton :label="$t('settings.general.report.cancel')" color="neutral" variant="ghost" size="sm" :disabled="busy" @click="open = false" />
        <UButton :label="$t('settings.general.report.submit')" icon="i-lucide-send" color="primary" size="sm" :loading="busy" @click="form?.submit()" />
      </div>
    </template>
  </UiModal>
</template>
