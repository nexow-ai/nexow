<script setup lang="ts">
// Two-factor enrolment: scan → verify → done.
//
// Three details that matter more than they look:
//
//   * The QR is Supabase's SVG document rendered through a data: URI, never
//     v-html. It arrives over TLS from our own auth server, but "trusted enough"
//     is not a reason to open an innerHTML sink in the security panel.
//   * The secret is shown in full, selectable, next to the QR. A phone without a
//     camera, a desktop authenticator, a password manager — all of them need the
//     text, and hiding it behind "trouble scanning?" is a small cruelty.
//   * Closing without verifying unenrolls the half-made factor. Supabase refuses a
//     second factor with the same friendly name, so debris left here would break
//     every later attempt with a message about something the user never finished.
import { computed, ref, watch } from 'vue'
import type { MfaEnrolment } from '~/composables/account/useMfa'

const { t } = useI18n({ useScope: 'global' })
const mfa = useMfa()

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [v: boolean]; done: [] }>()

const enrolment = ref<MfaEnrolment | null>(null)
const code = ref('')
const error = ref<string | null>(null)
const starting = ref(false)
const verifying = ref(false)
const copied = ref(false)

/** Supabase hands back an <svg> document; a data: URI keeps it out of innerHTML. */
const qrSrc = computed(() =>
  enrolment.value ? `data:image/svg+xml;utf-8,${encodeURIComponent(enrolment.value.qrCode)}` : ''
)

/** Grouped 4-4 purely for reading it off the screen. */
const prettySecret = computed(() => (enrolment.value?.secret ?? '').replace(/(.{4})/g, '$1 ').trim())

const canVerify = computed(() => /^\d{6}$/.test(code.value.replace(/\D/g, '')))

watch(
  () => props.open,
  async (isOpen) => {
    if (!isOpen) {
      // Abandoned before verifying — take the debris with us.
      if (enrolment.value) void mfa.cancelEnrol(enrolment.value.factorId)
      enrolment.value = null
      code.value = ''
      error.value = null
      copied.value = false
      return
    }
    starting.value = true
    error.value = null
    const { enrolment: made, error: err } = await mfa.startEnrol()
    starting.value = false
    if (err || !made) {
      error.value = err ?? t('account.mfa.enrol.failed')
      return
    }
    enrolment.value = made
  }
)

async function copySecret(): Promise<void> {
  if (!enrolment.value || !import.meta.client) return
  try {
    await navigator.clipboard.writeText(enrolment.value.secret)
    copied.value = true
    setTimeout(() => { copied.value = false }, 1600)
  } catch {
    // Clipboard denied (insecure context / permission) — the secret is on screen
    // and selectable, which is the fallback that always works.
  }
}

async function verify(): Promise<void> {
  if (!enrolment.value || !canVerify.value || verifying.value) return
  verifying.value = true
  error.value = null
  const { error: err } = await mfa.completeEnrol(enrolment.value.factorId, code.value)
  verifying.value = false
  if (err) {
    error.value = err
    code.value = ''
    return
  }
  // Cleared: the factor is verified, so the close watcher must not unenroll it.
  enrolment.value = null
  emit('update:open', false)
  emit('done')
}
</script>

<template>
  <UiModal
    :open="open"
    :title="t('account.mfa.enrol.title')"
    :description="t('account.mfa.enrol.description')"
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <div v-if="starting" class="flex items-center justify-center gap-2 py-8 text-xs text-muted">
          <UIcon name="i-lucide-loader-circle" class="size-4 animate-spin" />
          {{ t('account.mfa.enrol.preparing') }}
        </div>

        <template v-else-if="enrolment">
          <!-- Step 1 — scan -->
          <div class="flex flex-col items-center gap-2">
            <p class="text-[11px] font-medium text-highlighted">{{ t('account.mfa.enrol.step1') }}</p>
            <div class="rounded-lg bg-white p-2">
              <img :src="qrSrc" :alt="t('account.mfa.enrol.qrAlt')" class="size-40" width="160" height="160">
            </div>
          </div>

          <!-- Or type the secret -->
          <div class="flex flex-col gap-1.5 rounded-md border border-default bg-default/40 p-2.5">
            <p class="text-[11px] text-dimmed">{{ t('account.mfa.enrol.manual') }}</p>
            <div class="flex items-center gap-1.5">
              <code class="min-w-0 flex-1 select-all break-all rounded bg-elevated px-2 py-1 font-mono text-[11px] text-highlighted">
                {{ prettySecret }}
              </code>
              <UButton
                :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
                :color="copied ? 'success' : 'neutral'"
                variant="ghost"
                size="3xs"
                square
                :aria-label="t('account.mfa.enrol.copySecret')"
                @click="copySecret()"
              />
            </div>
          </div>

          <!-- Step 2 — verify -->
          <UFormField :label="t('account.mfa.enrol.step2')" name="code">
            <UInput
              v-model="code"
              inputmode="numeric"
              autocomplete="one-time-code"
              maxlength="7"
              autofocus
              :placeholder="t('account.mfa.codePlaceholder')"
              size="md"
              class="w-full font-mono tracking-[0.3em]"
              @keyup.enter="verify()"
            />
          </UFormField>
        </template>

        <p v-if="error" class="flex items-start gap-1.5 text-xs text-error">
          <UIcon name="i-lucide-triangle-alert" class="mt-px size-3.5 shrink-0" />
          <span>{{ error }}</span>
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full justify-end gap-2">
        <UButton
          :label="t('account.mfa.enrol.cancel')"
          color="neutral"
          variant="soft"
          :disabled="verifying"
          @click="emit('update:open', false)"
        />
        <UButton
          :label="t('account.mfa.enrol.verify')"
          icon="i-lucide-shield-check"
          color="primary"
          :loading="verifying"
          :disabled="!canVerify"
          @click="verify()"
        />
      </div>
    </template>
  </UiModal>
</template>
