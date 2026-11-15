<script setup lang="ts">
// Asks a signed-in account that never chose a UI language to pick one — once, at the
// first sign-in after the preference existed (so every account that predates it).
// New accounts choose in the onboarding setup instead, and are never asked here.
//
// Also the account-language host: it loads the stored choice when the workspace is
// ready (useLocalePreference applies it), and writes later switches through.
//
// Tapping a language switches the UI right away, so the rest of the prompt already
// reads in it; "Continue" records the choice. Dismissing keeps the current language
// and records that, so nobody is asked twice.

import { APP_LOCALES } from '~~/i18n/locale-manifest'

const { t, locale, setLocale } = useI18n({ useScope: 'global' })
const auth = useAuth()
const { bootState } = useAppBoot()
const { phase, pendingNewAccount } = useOnboarding()
const pref = useLocalePreference()

watch(
  () => [bootState.value, auth.userId.value] as const,
  ([state, id]) => {
    if (state === 'ready' && id) void pref.load()
  },
  { immediate: true }
)

// The onboarding setup shows the language chips: whatever is on when it closes is
// the account's choice, tapped or not.
watch(phase, (now, before) => {
  if (before === 'setup' && now !== 'setup') void pref.keepCurrent()
})

watch(locale, (code) => {
  if (code) void pref.follow(code)
})

const open = computed(() =>
  bootState.value === 'ready'
  && pref.needsChoice.value
  && phase.value === 'idle'
  && !pendingNewAccount.value
)

const switching = ref(false)
const saving = ref(false)

async function preview(code: string) {
  if (switching.value || code === locale.value) return
  switching.value = true
  try {
    await setLocale(code as typeof locale.value)
  } catch (err) {
    console.warn('[nexow] language switch failed', err)
  } finally {
    switching.value = false
  }
}

async function confirm() {
  if (saving.value) return
  saving.value = true
  try {
    await pref.choose(locale.value)
  } finally {
    saving.value = false
  }
}

function onOpenChange(value: boolean) {
  if (!value && open.value) void pref.keepCurrent()
}
</script>

<template>
  <UiModal
    :open="open"
    :title="t('account.languagePrompt.title')"
    :description="t('account.languagePrompt.body')"
    :ui="{ content: 'max-w-sm' }"
    @update:open="onOpenChange"
  >
    <template #body>
      <div class="flex flex-col gap-3" data-testid="language-prompt">
        <div class="grid grid-cols-2 gap-2">
          <UButton
            v-for="l in APP_LOCALES"
            :key="l.code"
            :label="l.name"
            :color="locale === l.code ? 'primary' : 'neutral'"
            :variant="locale === l.code ? 'solid' : 'outline'"
            :trailing-icon="locale === l.code ? 'i-lucide-check' : undefined"
            :aria-pressed="locale === l.code"
            :data-locale="l.code"
            :disabled="switching || saving"
            block
            @click="preview(l.code)"
          />
        </div>
        <UButton
          :label="t('account.languagePrompt.confirm')"
          color="primary"
          block
          :loading="saving || switching"
          @click="confirm"
        />
        <p class="text-center text-[11px] text-dimmed">
          {{ t('account.languagePrompt.hint') }}
        </p>
      </div>
    </template>
  </UiModal>
</template>
