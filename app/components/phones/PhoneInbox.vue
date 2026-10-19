<script setup lang="ts">
// The messages a phone's number has received, newest first, with whether each
// reached the device. Used by the phone editor.
import { computed } from 'vue'
import { usePhones } from '~/composables/phones/usePhones'

const props = defineProps<{ phoneId: string }>()

const { t, locale } = useI18n({ useScope: 'global' })
const phones = usePhones()
const messages = phones.messages(props.phoneId)

const rows = computed(() => messages.value)

function when(iso: string): string {
  try {
    return new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso))
  } catch {
    return iso
  }
}

function resend(id: string): void {
  void phones.requeueMessage(props.phoneId, id)
}
</script>

<template>
  <div class="flex flex-col gap-1.5" data-phone-inbox>
    <p v-if="!rows.length" class="text-[11px] leading-relaxed text-muted">{{ t('phones.editor.inboxEmpty') }}</p>
    <ul v-else class="flex flex-col gap-1">
      <li
        v-for="m in rows"
        :key="m.id"
        class="rounded-lg border border-default bg-elevated/30 px-2.5 py-1.5 text-left"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="truncate text-[11px] font-medium text-highlighted">{{ m.from_number }}</span>
          <span class="shrink-0 text-[10px] text-dimmed">{{ when(m.created_at) }}</span>
        </div>
        <p class="whitespace-pre-wrap break-words text-xs text-default">{{ m.body }}</p>
        <div class="mt-1 flex items-center justify-between gap-2">
          <span class="text-[10px]" :class="m.delivered_to_device_at ? 'text-success' : 'text-muted'">
            {{ m.delivered_to_device_at ? t('phones.editor.delivered') : t('phones.editor.pending') }}
          </span>
          <button
            v-if="m.delivered_to_device_at"
            type="button"
            class="text-[10px] font-medium text-muted underline-offset-2 hover:text-highlighted hover:underline"
            @click="resend(m.id)"
          >
            {{ t('phones.editor.resend') }}
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>
