<script setup lang="ts">
// The WhatsApp (QR link) connect step. The user accepts the unofficial-protocol risk, we
// ask the Nexow server (-> the socket worker) to start a link, and draw the QR it returns;
// polling shows the QR rotating (~20 s) until the phone scans it. The QR text is drawn here,
// on the device, by the existing QrCode component. `linked` fires once, when the link opens.
import {
  fetchWhatsappState, startWhatsappLink, type WhatsappState
} from '~/connections/providers/lib/whatsappLink'

// `fresh` is true when the user just scanned; false when the link was already open on mount.
const emit = defineEmits<{ linked: [phone: string, fresh: boolean] }>()
const { t } = useI18n({ useScope: 'global' })

const POLL_MS = 2000
const risk = ref(false)
const busy = ref(false)
const error = ref('')
const state = ref<WhatsappState>({ status: 'idle', qr: null })
let timer: ReturnType<typeof setInterval> | undefined

function stop() {
  if (timer) clearInterval(timer)
  timer = undefined
}

function message(e: unknown): string {
  const err = e as { statusMessage?: string; data?: { statusMessage?: string }; message?: string }
  return err?.data?.statusMessage || err?.statusMessage || err?.message || String(e)
}

async function poll() {
  try {
    state.value = await fetchWhatsappState()
    if (state.value.status === 'open') {
      stop()
      emit('linked', state.value.phone ?? '', true)
    } else if (state.value.status === 'expired' || state.value.status === 'idle') {
      stop()
    }
  } catch (e) {
    stop()
    error.value = message(e)
  }
}

async function onLink() {
  if (!risk.value) return
  busy.value = true
  error.value = ''
  try {
    state.value = await startWhatsappLink()
    stop()
    timer = setInterval(poll, POLL_MS)
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}

// Already linked from an earlier session: offer to add the connection straight away.
onMounted(async () => {
  try {
    const s = await fetchWhatsappState()
    if (s.status === 'open') {
      state.value = s
      emit('linked', s.phone ?? '', false)
    }
  } catch {
    // The worker may be unavailable; the Link button reports it when pressed.
  }
})
onBeforeUnmount(stop)
</script>

<template>
  <div class="flex flex-col gap-1.5">
    <template v-if="state.status === 'qr' && state.qr">
      <div class="flex flex-col items-center gap-1.5">
        <WidgetsInstallQrCode :value="state.qr" :label="t('connections.detail.whatsappQrLabel')" />
        <p class="text-center text-[11px] leading-4 text-muted">
          {{ t('connections.detail.whatsappScan') }}
        </p>
      </div>
    </template>
    <p v-else-if="state.status === 'connecting'" class="text-[11px] text-muted">
      {{ t('connections.detail.whatsappConnecting') }}
    </p>
    <p v-else-if="state.status === 'open'" class="text-[11px] text-success">
      {{ t('connections.detail.whatsappLinked', { phone: state.phone || '' }) }}
    </p>
    <template v-else>
      <p v-if="state.status === 'expired'" class="text-[11px] text-warning">
        {{ t('connections.detail.whatsappExpired') }}
      </p>
      <label class="flex items-start gap-1.5 text-[10px] leading-4 text-dimmed">
        <UCheckbox v-model="risk" size="xs" />
        <span>{{ t('connections.detail.whatsappRisk') }}</span>
      </label>
      <UButton
        icon="i-lucide-qr-code"
        color="primary"
        size="xs"
        block
        :loading="busy"
        :disabled="!risk"
        @click="onLink"
      >
        {{ t('connections.detail.whatsappLink') }}
      </UButton>
    </template>
    <p v-if="error" class="text-[11px] text-error">{{ error }}</p>
  </div>
</template>
