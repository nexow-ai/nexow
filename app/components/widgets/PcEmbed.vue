<script setup lang="ts">
// The live PC desktop a widget asked for (ctx.embed.pc). Overlaid on the sandbox by
// MediaEmbed, like CameraEmbed. The machine is a cloud VM tracked in virtual_machines;
// this component resolves it by the vmId stamped in the widget code, shows its lifecycle
// state, and when it is running streams the desktop:
//   - console kind 'vnc'    → noVNC (RFB) connected straight to the provider's console
//                             WebSocket (the API token never reaches the browser).
//   - console kind 'iframe'  → the provider's own console page in a sandboxed iframe.
// Stop/resume, fullscreen, Ctrl-Alt-Del and the persistence mode are in the control bar.

import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import type RFB from '@novnc/novnc'
import type { VmConsole, VmSuspendMode } from '~/widgets/vm/types'
import { creditsPerHourForVm } from '~/codegen/credits'

const props = defineProps<{ vmId: string; title: string }>()
const { t } = useI18n({ useScope: 'global' })

const vmStore = useVirtualMachines()
const row = computed(() => vmStore.byKey(props.vmId))
const status = computed(() => row.value?.status ?? 'loading')
const suspendMode = computed<VmSuspendMode>(() => (row.value?.suspend_mode as VmSuspendMode) ?? 'hibernate')
const outOfCredits = computed(() => row.value?.pause_reason === 'credits')
const estPerHour = computed(() => (row.value ? creditsPerHourForVm(row.value.price_cents_per_hour) : 0))

const screenEl = ref<HTMLDivElement | null>(null)
const rfb = shallowRef<RFB | null>(null)
const iframeUrl = ref<string | null>(null)
const connecting = ref(false)
const connError = ref('')
const busy = ref(false)
let disposed = false

onMounted(() => {
  vmStore.start()
})

async function connect(): Promise<void> {
  if (connecting.value || rfb.value || iframeUrl.value) return
  const id = row.value?.id
  if (!id) return
  connecting.value = true
  connError.value = ''
  try {
    const consoleInfo: VmConsole = await vmStore.openConsole(id)
    if (disposed) return
    if (consoleInfo.kind === 'iframe') {
      iframeUrl.value = consoleInfo.url
    } else {
      await connectVnc(consoleInfo.wssUrl, consoleInfo.password)
    }
  } catch (err) {
    connError.value = err instanceof Error ? err.message : String(err)
  } finally {
    connecting.value = false
  }
}

async function connectVnc(wssUrl: string, password: string): Promise<void> {
  const target = screenEl.value
  if (!target) return
  const { default: RFBClass } = await import('@novnc/novnc')
  if (disposed || !screenEl.value) return
  const client = new RFBClass(target, wssUrl, { credentials: { password } })
  client.scaleViewport = true
  client.resizeSession = false
  client.background = '#000'
  client.addEventListener('disconnect', () => {
    rfb.value = null
    // Reconnect if the PC is still meant to be running (e.g. the 1-minute console token
    // expired, or a transient drop) — fetch a fresh console and retry once.
    if (!disposed && row.value?.status === 'running') setTimeout(() => void connect(), 1000)
  })
  client.addEventListener('securityfailure', (e: Event) => {
    connError.value = (e as CustomEvent<{ reason?: string }>).detail?.reason || 'VNC security failure'
  })
  rfb.value = client
}

function teardown(): void {
  if (rfb.value) {
    try {
      rfb.value.disconnect()
    } catch {
      // ignore
    }
    rfb.value = null
  }
  iframeUrl.value = null
}

async function onStop(): Promise<void> {
  if (!row.value || busy.value) return
  busy.value = true
  teardown()
  try {
    await vmStore.power(row.value.id, 'stop')
  } finally {
    busy.value = false
  }
}

async function onResume(): Promise<void> {
  if (!row.value || busy.value) return
  busy.value = true
  try {
    await vmStore.power(row.value.id, 'start')
  } finally {
    busy.value = false
  }
}

async function toggleMode(): Promise<void> {
  if (!row.value || busy.value) return
  busy.value = true
  try {
    await vmStore.setMode(row.value.id, suspendMode.value === 'hibernate' ? 'keep_alive' : 'hibernate')
  } finally {
    busy.value = false
  }
}

function sendCtrlAltDel(): void {
  rfb.value?.sendCtrlAltDel()
}

function goFullscreen(): void {
  screenEl.value?.requestFullscreen?.().catch(() => {})
}

// Connect when the PC is running; tear the view down when it leaves running.
watch(
  () => status.value,
  (s) => {
    if (s === 'running') void connect()
    else teardown()
  },
  { immediate: true }
)

onBeforeUnmount(() => {
  disposed = true
  teardown()
})
</script>

<template>
  <div class="absolute inset-0 flex flex-col bg-black text-white">
    <!-- Live desktop -->
    <div class="relative min-h-0 flex-1">
      <div v-if="status === 'running'" ref="screenEl" class="absolute inset-0 bg-black">
        <iframe
          v-if="iframeUrl"
          :src="iframeUrl"
          class="h-full w-full border-0 bg-black"
          :title="`${title} console`"
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-pointer-lock"
          referrerpolicy="no-referrer"
        />
        <div
          v-if="connecting"
          class="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-white/70"
        >
          {{ t('widget.pc.connecting') }}
        </div>
        <div
          v-else-if="connError"
          class="absolute inset-0 flex flex-col items-center justify-center gap-2 px-4 text-center"
        >
          <UIcon name="i-lucide-triangle-alert" class="size-6 text-amber-400" />
          <p class="max-w-full text-xs text-white/80">{{ connError }}</p>
          <UButton size="xs" color="neutral" variant="soft" @click="connect">{{ t('widget.pc.retry') }}</UButton>
        </div>
      </div>

      <!-- Non-running states -->
      <div v-else class="absolute inset-0 flex flex-col items-center justify-center gap-3 px-5 text-center">
        <UIcon
          :name="status === 'error' ? 'i-lucide-triangle-alert' : 'i-lucide-monitor'"
          class="size-7 text-white/70"
        />
        <p class="text-sm font-medium text-white/90">{{ title }}</p>

        <template v-if="status === 'provisioning' || status === 'starting'">
          <p class="text-xs text-white/60">{{ t('widget.pc.provisioning') }}</p>
        </template>
        <template v-else-if="status === 'stopping' || status === 'removing'">
          <p class="text-xs text-white/60">{{ t(`widget.pc.${status}`) }}</p>
        </template>
        <template v-else-if="status === 'off'">
          <p class="text-xs text-white/60">
            {{ outOfCredits ? t('widget.pc.outOfCredits') : t('widget.pc.stopped') }}
          </p>
          <UButton size="xs" color="primary" :loading="busy" icon="i-lucide-play" @click="onResume">
            {{ t('widget.pc.resume') }}
          </UButton>
        </template>
        <template v-else-if="status === 'error'">
          <p class="max-w-full text-xs text-amber-300">{{ row?.last_error || t('widget.pc.error') }}</p>
          <UButton size="xs" color="neutral" variant="soft" :loading="busy" @click="onResume">
            {{ t('widget.pc.retry') }}
          </UButton>
        </template>
        <template v-else>
          <p class="text-xs text-white/60">{{ t('widget.pc.loading') }}</p>
        </template>
      </div>
    </div>

    <!-- Control bar -->
    <div
      v-if="row && status !== 'loading'"
      class="flex items-center gap-1 border-t border-white/10 bg-black/60 px-2 py-1 text-white/80"
    >
      <UButton
        v-if="status === 'running'"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-power"
        :loading="busy"
        :title="t('widget.pc.stop')"
        @click="onStop"
      />
      <UButton
        v-else-if="status === 'off'"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-play"
        :loading="busy"
        :title="t('widget.pc.resume')"
        @click="onResume"
      />
      <UButton
        v-if="status === 'running' && !iframeUrl"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-keyboard"
        :title="t('widget.pc.ctrlAltDel')"
        @click="sendCtrlAltDel"
      />
      <UButton
        v-if="status === 'running'"
        size="xs"
        color="neutral"
        variant="ghost"
        icon="i-lucide-maximize"
        :title="t('widget.pc.fullscreen')"
        @click="goFullscreen"
      />
      <div class="flex-1" />
      <button
        type="button"
        class="rounded px-1.5 py-0.5 text-[10px] text-white/60 hover:bg-white/10"
        :title="t('widget.pc.suspendModeHint')"
        :disabled="busy"
        @click="toggleMode"
      >
        {{ suspendMode === 'hibernate' ? t('widget.pc.modeHibernate') : t('widget.pc.modeKeepAlive') }}
      </button>
      <span class="px-1 text-[10px] tabular-nums text-white/40">{{ t('widget.pc.perHour', { n: estPerHour }) }}</span>
    </div>
  </div>
</template>
