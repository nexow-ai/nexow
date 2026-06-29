<script setup lang="ts">
// About / footer for the General tab: the live app version (read from
// runtimeConfig.public.appVersion, which Nuxt sources from package.json), a
// "Beta" badge, and a "Report a bug" modal.
//
// Local-first app with no Nexow server, so a bug report can't POST anywhere of
// ours. Instead we open a pre-filled GitHub issue in a new tab — the user stays
// in control of what's sent, and diagnostics (version, browser, URL) are only
// appended when they opt in.
import type { FormError, FormSubmitEvent } from '@nuxt/ui'
import { notify } from '~/utils/notify'

const REPO = 'nexow-ai/nexow'

const { t } = useI18n()
const { public: { appVersion } } = useRuntimeConfig()

const open = ref(false)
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

function diagnostics() {
  // Guarded for SSR/tests where window/navigator may be absent.
  const ua = import.meta.client ? navigator.userAgent : ''
  const url = import.meta.client ? location.href : ''
  return [
    '',
    '---',
    `- Version: ${appVersion}`,
    ua ? `- Browser: ${ua}` : '',
    url ? `- URL: ${url}` : ''
  ].filter(Boolean).join('\n')
}

function onSubmit(_event: FormSubmitEvent<ReportState>) {
  const body = state.description.trim() + (state.includeDiagnostics ? `\n${diagnostics()}` : '')
  const params = new URLSearchParams({
    title: state.title.trim(),
    body,
    labels: 'bug'
  })
  const href = `https://github.com/${REPO}/issues/new?${params.toString()}`
  if (import.meta.client) window.open(href, '_blank', 'noopener,noreferrer')
  notify({ level: 'success', title: t('settings.general.report.opened') })
  open.value = false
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
        <UBadge :label="$t('settings.general.about.beta')" color="primary" variant="subtle" size="sm" />
      </div>
      <span class="font-mono text-xs text-dimmed">v{{ appVersion }}</span>
    </div>

    <UModal v-model:open="open" :title="$t('settings.general.report.modalTitle')" :description="$t('settings.general.report.modalDescription')">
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
        </UForm>
      </template>
      <template #footer>
        <div class="flex w-full justify-end gap-2">
          <UButton :label="$t('settings.general.report.cancel')" color="neutral" variant="ghost" size="sm" @click="open = false" />
          <UButton :label="$t('settings.general.report.submit')" icon="i-lucide-external-link" color="primary" size="sm" @click="form?.submit()" />
        </div>
      </template>
    </UModal>
  </section>
</template>
