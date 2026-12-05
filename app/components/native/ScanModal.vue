<script setup lang="ts">
// Point the phone at a QR code and go where it says.
//
// The handoff this exists for: a dashboard, marketplace asset or profile is open
// on a laptop, and the user wants it on the phone in their hand. Typing the URL
// is the alternative, and it is a bad one.
//
// Same-origin codes are followed as in-app routes (the deep-link params already
// drive panels, workspaces and screens). Anything else is SHOWN, never followed:
// a QR code is an untrusted input that the user pointed a camera at, and
// silently navigating to whatever it encodes is how a sticker on a lamppost
// becomes a phishing page.

const open = defineModel<boolean>({ default: false })

const { t } = useI18n({ useScope: 'global' })
const router = useRouter()
const { videoEl, cameraError, scannerSupported, scanning, startScan, stopScan } = useBarcodeScanner()

/** A scanned value that is NOT one of ours — shown for the user to decide on. */
const foreign = ref<string | null>(null)

function isInternal(value: string): URL | null {
  try {
    const url = new URL(value, window.location.origin)
    return url.origin === window.location.origin ? url : null
  } catch {
    // Not a URL at all (a plain string, a wifi: code, a payment code).
    return null
  }
}

function onScanned(value: string): boolean {
  const internal = isInternal(value)
  if (internal) {
    open.value = false
    void router.push(`${internal.pathname}${internal.search}${internal.hash}`)
    return true
  }
  foreign.value = value
  return true
}

async function begin() {
  foreign.value = null
  await startScan(onScanned)
}

async function copyForeign() {
  if (!foreign.value) return
  try {
    await navigator.clipboard.writeText(foreign.value)
  } catch {
    /* clipboard unavailable */
  }
}

// The camera must stop the moment the sheet closes — a live capture indicator
// over a dismissed modal is indistinguishable from an app that is watching you.
watch(open, (isOpen) => {
  if (isOpen) void begin()
  else stopScan()
})

onBeforeUnmount(stopScan)
</script>

<template>
  <UiModal v-model:open="open" :title="t('native.scan.title')" :description="t('native.scan.hint')">
    <template #body>
      <div class="flex flex-col gap-3">
        <p v-if="!scannerSupported" class="text-xs text-muted">
          {{ t('native.scan.unsupported') }}
        </p>

        <template v-else>
          <div class="relative aspect-square w-full overflow-hidden rounded-lg bg-elevated">
            <video ref="videoEl" class="size-full object-cover" playsinline muted />
            <!-- Reticle: without it people hold the phone too far back and the
                 detector never resolves a code. -->
            <div v-if="scanning" class="pointer-events-none absolute inset-[18%] rounded-lg border-2 border-primary/70" />
          </div>

          <p v-if="cameraError === 'denied'" class="text-xs text-error">{{ t('native.scan.denied') }}</p>
          <p v-else-if="cameraError === 'notFound'" class="text-xs text-error">{{ t('native.scan.noCamera') }}</p>
          <p v-else-if="cameraError === 'inUse'" class="text-xs text-error">{{ t('native.scan.inUse') }}</p>
          <p v-else class="text-xs text-dimmed">{{ t('native.scan.aim') }}</p>

          <!-- A code we won't follow. Shown in full so the user can judge it. -->
          <div v-if="foreign" class="flex flex-col gap-1.5 rounded-md border border-default p-2">
            <span class="text-xs font-medium text-muted">{{ t('native.scan.external') }}</span>
            <code class="break-all text-xs text-highlighted">{{ foreign }}</code>
            <div class="flex gap-1">
              <UButton
                :label="t('native.scan.copy')"
                icon="i-lucide-clipboard"
                size="xs"
                color="neutral"
                variant="subtle"
                @click="copyForeign"
              />
              <UButton
                :label="t('native.scan.again')"
                icon="i-lucide-rotate-ccw"
                size="xs"
                color="primary"
                variant="ghost"
                @click="begin"
              />
            </div>
          </div>
        </template>
      </div>
    </template>
  </UiModal>
</template>
