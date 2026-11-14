<script setup lang="ts">
// The messages a phone's number has received, newest first, with whether each
// reached the device — and the one-time code in it, one tap to copy (what most
// texts to a cloud phone are). Used by the phone editor and, dark, by the
// handset's inbox sheet.
import { computed, ref } from 'vue'
import { usePhones } from '~/composables/phones/usePhones'
import { oneTimeCode } from '~/utils/phones/deviceInput'

const props = defineProps<{ phoneId: string; dark?: boolean }>()

const { t, locale } = useI18n({ useScope: 'global' })
const phones = usePhones()
const messages = phones.messages(props.phoneId)
const copied = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | null = null

const rows = computed(() => messages.value.map((m) => ({ ...m, code: oneTimeCode(m.body) })))

function when(iso: string): string {
  try {
    return new Intl.DateTimeFormat(locale.value, { dateStyle: 'short', timeStyle: 'short' }).format(new Date(iso))
  } catch {
    return iso
  }
}

async function copy(id: string, code: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(code)
    copied.value = id
    if (copiedTimer) clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => { copied.value = null }, 1800)
  } catch {
    // clipboard refused (permissions): the code is on screen to read
  }
}

function resend(id: string): void {
  void phones.requeueMessage(props.phoneId, id).catch(() => {})
}
</script>

<template>
  <div class="flex flex-col gap-1.5" data-phone-inbox>
    <p v-if="!rows.length" class="text-[11px] leading-relaxed" :class="dark ? 'text-white/55' : 'text-muted'">{{ t('phones.editor.inboxEmpty') }}</p>
    <ul v-else class="flex flex-col gap-1">
      <li
        v-for="m in rows"
        :key="m.id"
        class="rounded-lg border px-2.5 py-1.5 text-left"
        :class="dark ? 'border-white/10 bg-white/6' : 'border-default bg-elevated/30'"
      >
        <div class="flex items-center justify-between gap-2">
          <span class="truncate text-[11px] font-medium" :class="dark ? 'text-white' : 'text-highlighted'">{{ m.from_number }}</span>
          <span class="shrink-0 text-[10px]" :class="dark ? 'text-white/45' : 'text-dimmed'">{{ when(m.created_at) }}</span>
        </div>
        <p class="whitespace-pre-wrap break-words text-xs" :class="dark ? 'text-white/85' : 'text-default'">{{ m.body }}</p>
        <button
          v-if="m.code"
          type="button"
          class="mt-1 inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono text-xs font-semibold tracking-widest"
          :class="dark ? 'bg-white/12 text-white hover:bg-white/20' : 'bg-primary/10 text-primary hover:bg-primary/15'"
          :aria-label="t('phones.inbox.copyCode', { code: m.code })"
          data-phone-otp
          @click="copy(m.id, m.code)"
        >
          {{ m.code }}
          <UIcon :name="copied === m.id ? 'i-lucide-check' : 'i-lucide-copy'" class="size-3" />
        </button>
        <div class="mt-1 flex items-center justify-between gap-2">
          <span class="text-[10px]" :class="m.delivered_to_device_at ? 'text-success' : dark ? 'text-white/45' : 'text-muted'">
            {{ m.delivered_to_device_at ? t('phones.editor.delivered') : t('phones.editor.pending') }}
          </span>
          <button
            v-if="m.delivered_to_device_at"
            type="button"
            class="text-[10px] font-medium underline-offset-2 hover:underline"
            :class="dark ? 'text-white/55 hover:text-white' : 'text-muted hover:text-highlighted'"
            @click="resend(m.id)"
          >
            {{ t('phones.editor.resend') }}
          </button>
        </div>
      </li>
    </ul>
  </div>
</template>
