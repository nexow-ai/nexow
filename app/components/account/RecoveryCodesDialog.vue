<script setup lang="ts">
// The one and only time these codes exist outside a hash.
//
// So the dialog is built around that fact rather than around looking tidy: it is
// not dismissible by accident, it offers copy AND download AND print-friendly
// text, and the confirm button stays disabled until the user has taken the codes
// somewhere — a "Done" you can click reflexively is how people end up with 2FA and
// no way back.
//
// Downloading writes a plain .txt through a Blob URL that is revoked immediately;
// nothing is uploaded, and the file never touches our servers.
import { computed, ref, watch } from 'vue'

const { t } = useI18n({ useScope: 'global' })

const props = defineProps<{ open: boolean; codes: string[] }>()
const emit = defineEmits<{ 'update:open': [v: boolean] }>()

const taken = ref(false)
const copied = ref(false)

watch(
  () => props.open,
  (isOpen) => {
    if (isOpen) {
      taken.value = false
      copied.value = false
    }
  }
)

const asText = computed(() =>
  [t('account.mfa.recovery.fileHeader'), '', ...props.codes, '', t('account.mfa.recovery.fileFooter')].join('\n')
)

async function copyAll(): Promise<void> {
  if (!import.meta.client) return
  try {
    await navigator.clipboard.writeText(props.codes.join('\n'))
    copied.value = true
    taken.value = true
    setTimeout(() => { copied.value = false }, 1600)
  } catch {
    // Clipboard denied — the codes are on screen and selectable, and Download works.
  }
}

function download(): void {
  if (!import.meta.client) return
  const blob = new Blob([asText.value], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = 'nexow-recovery-codes.txt'
  a.click()
  URL.revokeObjectURL(url)
  taken.value = true
}
</script>

<template>
  <UiModal
    :open="open"
    :dismissible="false"
    :title="t('account.mfa.recovery.dialogTitle')"
    :description="t('account.mfa.recovery.dialogBody')"
    @update:open="emit('update:open', $event)"
  >
    <template #body>
      <div class="flex flex-col gap-3">
        <div class="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/5 p-2.5">
          <UIcon name="i-lucide-triangle-alert" class="mt-0.5 size-4 shrink-0 text-warning" />
          <p class="text-[11px] leading-relaxed text-dimmed">{{ t('account.mfa.recovery.onceWarning') }}</p>
        </div>

        <ul class="grid grid-cols-2 gap-1.5 rounded-md border border-default bg-default/40 p-2.5">
          <li
            v-for="code in codes"
            :key="code"
            class="select-all rounded bg-elevated px-2 py-1 text-center font-mono text-xs tracking-wide text-highlighted"
          >
            {{ code }}
          </li>
        </ul>

        <div class="flex flex-wrap gap-1.5">
          <UButton
            :label="copied ? t('account.mfa.recovery.copied') : t('account.mfa.recovery.copy')"
            :icon="copied ? 'i-lucide-check' : 'i-lucide-copy'"
            :color="copied ? 'success' : 'neutral'"
            variant="subtle"
            size="xs"
            @click="copyAll()"
          />
          <UButton
            :label="t('account.mfa.recovery.download')"
            icon="i-lucide-download"
            color="neutral"
            variant="subtle"
            size="xs"
            @click="download()"
          />
        </div>

        <p class="flex items-start gap-1.5 text-[11px] text-dimmed">
          <UIcon name="i-lucide-info" class="mt-0.5 size-3 shrink-0" />
          <span>{{ t('account.mfa.recovery.whatTheyDo') }}</span>
        </p>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-between gap-2">
        <p class="text-[11px] text-dimmed">
          {{ taken ? t('account.mfa.recovery.savedHint') : t('account.mfa.recovery.saveFirst') }}
        </p>
        <UButton
          :label="t('account.mfa.recovery.done')"
          icon="i-lucide-check"
          color="primary"
          :disabled="!taken"
          @click="emit('update:open', false)"
        />
      </div>
    </template>
  </UiModal>
</template>
