<script setup lang="ts">
// About / footer for the General tab: the live app version (read from
// runtimeConfig.public.appVersion, which Nuxt sources from package.json), a
// "Beta" badge, and a "Report a bug" modal.
//
// The report POSTs to our own community endpoint (server/api/community/report).
// Diagnostics (version, browser, URL) are only attached when the user opts in.
import type { FormError, FormSubmitEvent } from '@nuxt/ui'
import { notify } from '~/utils/notify'

const { t } = useI18n()
const { public: { appVersion } } = useRuntimeConfig()

const open = ref(false)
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

function validate(s: ReportState): FormError[] {
  const errors: FormError[] = []
  if (!s.title.trim()) errors.push({ name: 'title', message: t('settings.general.report.titleRequired') })
  if (!s.description.trim()) errors.push({ name: 'description', message: t('settings.general.report.descriptionRequired') })
  return errors
}

function diagnostics(): string {
  // Browser + URL only; the version travels as its own payload field. Guarded
  // for SSR/tests where navigator/location may be absent.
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
    await $fetch('/api/community/report', {
      method: 'POST',
      body: {
        title: state.title.trim(),
        description: state.description.trim(),
        // Version always travels with the report; the heavier diagnostics
        // (browser, URL) are only attached when the user opts in.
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
  <section class="mb-1">
    <div class="px-1 pb-1.5 pt-1 text-xs font-medium text-muted">{{ $t('settings.general.report.title') }}</div>
    <div class="flex flex-col gap-2 px-1">
      <p class="text-xs text-dimmed">{{ $t('settings.general.report.hint') }}</p>
      <UButton
        :label="$t('settings.general.report.button')"
        icon="i-lucide-bug"
        size="xs"
        color="neutral"
        variant="subtle"
        class="w-fit"
        @click="open = true"
      />
    </div>

    <!-- Version + Beta footer -->
    <div class="mt-3 flex items-center justify-between border-t border-default px-1 pt-2">
      <div class="flex items-center gap-1.5">
        <span class="text-xs text-dimmed">Nexow</span>
        <UBadge :label="$t('settings.general.about.beta')" color="primary" variant="subtle" size="xs" />
        <span class="font-mono text-[11px] text-dimmed pt-0.5">v{{ appVersion }}</span>
      </div>
    </div>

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
  </section>
</template>
