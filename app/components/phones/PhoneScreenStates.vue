<script setup lang="ts">
// Everything the handset's SCREEN shows when it is not showing the device: setting
// up, booting, waiting for a slot, saving, off (a lock screen with a big power
// button and "last saved"), paused, suspended, failed, deleting. One primary
// action per state, an elapsed clock on every wait, words — never a raw provider
// state. Emits intents; PhoneEmbed carries them out.
import { computed, ref } from 'vue'
import type { PhoneRow } from '~/composables/phones/usePhones'
import { knownPhoneError, type PhoneView } from '~/utils/phones/phoneView'

const props = defineProps<{
  view: PhoneView
  phone: PhoneRow | undefined
  hasNumber: boolean
  phoneTag: string
  minuteCredits: number | null
  busy: boolean
  actionError: string
  /** A ticking clock (ms) for the elapsed timers. */
  now: number
  idleMinutes: number
}>()

const emit = defineEmits<{
  powerOn: []
  powerOff: []
  retry: []
  topUp: []
  delete: []
}>()

const { t, locale } = useI18n({ useScope: 'global' })
const confirmDelete = ref(false)
const showDetails = ref(false)

function since(iso: string | null | undefined): number | null {
  const t0 = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t0) ? Math.max(0, props.now - t0) : null
}

function clock(ms: number | null): string {
  if (ms === null) return ''
  const s = Math.floor(ms / 1000)
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** "3 min ago" in the UI language. */
function ago(iso: string | null | undefined): string {
  const ms = since(iso)
  if (ms === null) return ''
  const rtf = new Intl.RelativeTimeFormat(locale.value, { numeric: 'auto' })
  const min = Math.round(ms / 60_000)
  if (min < 1) return rtf.format(0, 'minute')
  if (min < 60) return rtf.format(-min, 'minute')
  const h = Math.round(min / 60)
  if (h < 48) return rtf.format(-h, 'hour')
  return rtf.format(-Math.round(h / 24), 'day')
}

function date(iso: string | null | undefined): string {
  const t0 = iso ? Date.parse(iso) : Number.NaN
  return Number.isFinite(t0) ? new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(t0) : ''
}

const elapsed = computed(() => {
  const p = props.phone
  switch (props.view.kind) {
    case 'starting':
      return clock(since(p?.online_since))
    case 'saving':
      return clock(since(p?.status === 'stopping' ? p?.last_seen_at : p?.updated_at))
    case 'provisioning':
      return clock(since(p?.created_at))
    case 'pending':
    case 'waitingSlot':
      return clock(since(p?.updated_at))
    default:
      return ''
  }
})

const errorCode = computed(() => props.view.error)
const errorText = computed(() => {
  const known = knownPhoneError(errorCode.value)
  return known ? t(`phones.embed.errors.${known}`) : t('phones.embed.errors.generic')
})
const rawError = computed(() => (errorCode.value && !knownPhoneError(errorCode.value) ? errorCode.value : ''))

const provisioningSteps = computed(() =>
  props.hasNumber ? (['number', 'image', 'recipe'] as const) : (['image', 'recipe'] as const)
)
const provisioningIndex = computed(() => {
  const phase = props.phone?.phase ?? (props.hasNumber ? 'rent' : 'image')
  const step = phase === 'rent' || phase === 'number' ? 'number' : phase === 'image' || phase === 'image_wait' ? 'image' : 'recipe'
  return Math.max(0, (provisioningSteps.value as readonly string[]).indexOf(step))
})

const offBanner = computed(() => {
  if (props.view.kind !== 'off') return ''
  if (props.view.reason === 'idle') return t('phones.screen.off.idle', { minutes: props.idleMinutes })
  if (props.view.reason === 'session_cap') return t('phones.screen.off.sessionCap')
  if (props.view.error) return errorText.value
  return ''
})

const providerBody = computed(() => {
  const code = props.view.error
  if (code === 'device_lost_before_online' || code === 'start_timeout') return t('phones.screen.provider.bootFailed')
  if (code === 'save_failed' || code === 'save_timeout') return t('phones.screen.provider.saveFailed')
  return t('phones.embed.providerPaused.body')
})
</script>

<template>
  <div class="phone-screen absolute inset-0 flex flex-col items-center justify-center gap-2.5 px-5 text-center" :data-phone-view="view.kind">
    <!-- loading -->
    <template v-if="view.kind === 'loading'">
      <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/60" />
    </template>

    <!-- gone -->
    <template v-else-if="view.kind === 'gone'">
      <UIcon name="i-lucide-smartphone" class="size-7 text-white/50" />
      <p class="text-sm font-medium text-white/85">{{ t('phones.embed.gone') }}</p>
      <p class="text-xs text-white/55">{{ t('phones.embed.goneHint') }}</p>
    </template>

    <!-- setting up -->
    <template v-else-if="view.kind === 'provisioning'">
      <div class="phone-boot-ring"><UIcon name="i-simple-icons-android" class="size-7 text-emerald-300" /></div>
      <p class="text-sm font-semibold text-white">{{ hasNumber ? t('phones.provisioning.title') : t('phones.provisioning.titleDevice') }}</p>
      <ol class="flex flex-col items-start gap-1 text-xs">
        <li
          v-for="(step, i) in provisioningSteps"
          :key="step"
          class="flex items-center gap-1.5"
          :class="i < provisioningIndex ? 'text-white/50' : i === provisioningIndex ? 'text-white' : 'text-white/30'"
        >
          <UIcon :name="i < provisioningIndex ? 'i-lucide-check' : i === provisioningIndex ? 'i-lucide-loader-circle' : 'i-lucide-circle'" class="size-3.5" :class="i === provisioningIndex ? 'animate-spin' : ''" />
          {{ t(`phones.provisioning.steps.${step}`) }}
        </li>
      </ol>
      <p v-if="view.error" class="text-[11px] text-amber-200/90">{{ t('phones.screen.retrying') }}</p>
      <p class="text-[11px] text-white/45">{{ view.queuedOn ? t('phones.screen.startsWhenReady') : t('phones.screen.setupHint') }}</p>
      <button v-if="!view.queuedOn" type="button" class="phone-screen-btn" :disabled="busy" @click="emit('powerOn')">
        <UIcon name="i-lucide-power" class="size-3.5" /> {{ t('phones.screen.startWhenReady') }}
      </button>
    </template>

    <!-- start requested / waiting for a free device -->
    <template v-else-if="view.kind === 'pending' || view.kind === 'waitingSlot'">
      <div class="phone-boot-ring"><UIcon :name="view.kind === 'waitingSlot' ? 'i-lucide-hourglass' : 'i-lucide-power'" class="size-6 text-white/80" /></div>
      <p class="text-sm font-semibold text-white">{{ view.kind === 'waitingSlot' ? t('phones.screen.waitingSlot.title') : t('phones.screen.pending') }}</p>
      <p v-if="view.kind === 'waitingSlot'" class="text-xs text-white/60">{{ view.error === 'provider_capacity' ? t('phones.screen.waitingSlot.provider') : t('phones.screen.waitingSlot.body') }}</p>
      <p v-else-if="view.error" class="text-[11px] text-amber-200/90">{{ t('phones.screen.retrying') }}</p>
      <p class="font-mono text-[11px] tabular-nums text-white/45">{{ elapsed }}</p>
      <button type="button" class="phone-screen-btn" :disabled="busy" @click="emit('powerOff')">{{ t('phones.screen.cancel') }}</button>
    </template>

    <!-- booting -->
    <template v-else-if="view.kind === 'starting'">
      <div class="phone-boot-ring phone-boot-ring--pulse"><UIcon name="i-simple-icons-android" class="size-8 text-emerald-300" /></div>
      <p class="text-sm font-semibold text-white">{{ t('phones.screen.booting') }}</p>
      <p class="text-xs text-white/55">{{ t('phones.screen.bootingHint') }}</p>
      <p class="font-mono text-[11px] tabular-nums text-white/45">{{ elapsed }}</p>
      <button type="button" class="phone-screen-btn" :disabled="busy" @click="emit('powerOff')">{{ t('phones.screen.cancel') }}</button>
    </template>

    <!-- saving -->
    <template v-else-if="view.kind === 'saving'">
      <div class="phone-boot-ring phone-boot-ring--pulse"><UIcon name="i-lucide-hard-drive-download" class="size-6 text-sky-300" /></div>
      <p class="text-sm font-semibold text-white">{{ t('phones.screen.saving.title') }}</p>
      <p class="text-xs text-white/60">{{ view.reason === 'idle' ? t('phones.screen.saving.idle', { minutes: idleMinutes }) : t('phones.screen.saving.body') }}</p>
      <p class="font-mono text-[11px] tabular-nums text-white/45">{{ elapsed }}</p>
      <template v-if="view.queuedOn">
        <p class="text-[11px] text-emerald-200/90">{{ t('phones.screen.saving.restartQueued') }}</p>
        <button type="button" class="phone-screen-btn" :disabled="busy" @click="emit('powerOff')">{{ t('phones.screen.saving.cancelRestart') }}</button>
      </template>
      <button v-else type="button" class="phone-screen-btn" :disabled="busy" @click="emit('powerOn')">
        <UIcon name="i-lucide-refresh-cw" class="size-3.5" /> {{ t('phones.screen.saving.restart') }}
      </button>
    </template>

    <!-- off: a lock screen -->
    <template v-else-if="view.kind === 'off'">
      <p class="text-xs font-medium uppercase tracking-[0.2em] text-white/45">{{ hasNumber ? t('phones.screen.off.phone') : t('phones.screen.off.device') }}</p>
      <p class="text-base font-semibold text-white">{{ phoneTag }}</p>
      <button
        type="button"
        class="phone-power"
        :disabled="busy"
        :aria-label="t('phones.embed.powerOn')"
        data-phone-power-on
        @click="emit('powerOn')"
      >
        <UIcon :name="busy ? 'i-lucide-loader-circle' : 'i-lucide-power'" class="size-8" :class="busy ? 'animate-spin' : ''" />
      </button>
      <p class="text-xs font-medium text-white/80">{{ t('phones.embed.powerOn') }}</p>
      <p v-if="phone?.last_saved_at" class="text-[11px] text-white/55">
        <UIcon name="i-lucide-shield-check" class="mr-0.5 inline size-3 align-[-2px] text-emerald-300" />
        {{ t('phones.screen.off.lastSaved', { when: ago(phone.last_saved_at) }) }}
      </p>
      <p v-else class="text-[11px] text-white/45">{{ t('phones.screen.off.persists') }}</p>
      <p v-if="offBanner" class="max-w-[15rem] rounded-md bg-white/8 px-2 py-1 text-[11px] text-white/70">{{ offBanner }}</p>
      <p v-if="minuteCredits !== null" class="text-[10px] text-white/40">{{ t('phones.embed.costPerMinute', { credits: minuteCredits.toLocaleString(locale) }) }}</p>
    </template>

    <!-- paused: out of credits, or the provider lost the device -->
    <template v-else-if="view.kind === 'paused'">
      <UIcon :name="view.reason === 'credits' ? 'i-lucide-wallet' : 'i-lucide-alert-triangle'" class="size-7 text-amber-300" />
      <p class="text-sm font-semibold text-white">{{ view.reason === 'credits' ? t('phones.embed.creditsPaused.title') : t('phones.screen.provider.title') }}</p>
      <p class="max-w-[15rem] text-xs text-white/60">{{ view.reason === 'credits' ? t('phones.embed.creditsPaused.body') : providerBody }}</p>
      <div class="flex items-center gap-1.5">
        <button v-if="view.reason === 'credits'" type="button" class="phone-screen-btn" @click="emit('topUp')">{{ t('phones.embed.suspended.topUp') }}</button>
        <button type="button" class="phone-screen-btn phone-screen-btn--primary" :disabled="busy" @click="emit('powerOn')">
          <UIcon name="i-lucide-power" class="size-3.5" /> {{ t('phones.embed.powerOn') }}
        </button>
      </div>
    </template>

    <!-- suspended -->
    <template v-else-if="view.kind === 'suspended'">
      <UIcon name="i-lucide-pause-circle" class="size-7 text-amber-300" />
      <p class="text-sm font-semibold text-white">{{ t('phones.embed.suspended.title') }}</p>
      <p class="text-xs text-white/60">{{ t('phones.embed.suspended.body') }}</p>
      <p v-if="phone?.rent_grace_until" class="text-[11px] text-amber-200/90">{{ t('phones.screen.suspendedUntil', { date: date(phone.rent_grace_until) }) }}</p>
      <button type="button" class="phone-screen-btn phone-screen-btn--primary" @click="emit('topUp')">{{ t('phones.embed.suspended.topUp') }}</button>
    </template>

    <!-- failed -->
    <template v-else-if="view.kind === 'error'">
      <UIcon name="i-lucide-alert-triangle" class="size-7 text-amber-300" />
      <p class="text-sm font-semibold text-white">{{ t('phones.embed.errorTitle') }}</p>
      <p class="max-w-[15rem] text-xs text-white/60">{{ errorText }}</p>
      <template v-if="!confirmDelete">
        <div class="flex items-center gap-1.5">
          <button type="button" class="phone-screen-btn phone-screen-btn--primary" :disabled="busy" @click="emit('retry')">
            <UIcon name="i-lucide-rotate-ccw" class="size-3.5" /> {{ t('phones.embed.retry') }}
          </button>
          <button type="button" class="phone-screen-btn" :disabled="busy" @click="confirmDelete = true">{{ t('phones.screen.delete') }}</button>
        </div>
      </template>
      <div v-else class="flex flex-col items-center gap-1.5 rounded-lg bg-white/8 p-2">
        <p class="text-[11px] text-white/80">{{ hasNumber ? t('phones.editor.deleteBody') : t('phones.editor.deleteBodyDevice') }}</p>
        <div class="flex items-center gap-1.5">
          <button type="button" class="phone-screen-btn" @click="confirmDelete = false">{{ t('phones.screen.cancel') }}</button>
          <button type="button" class="phone-screen-btn phone-screen-btn--danger" :disabled="busy" @click="emit('delete')">{{ t('phones.screen.delete') }}</button>
        </div>
      </div>
      <button v-if="rawError" type="button" class="text-[10px] text-white/40 underline-offset-2 hover:underline" @click="showDetails = !showDetails">
        {{ t('phones.screen.details') }}
      </button>
      <p v-if="showDetails && rawError" class="max-w-[15rem] break-words font-mono text-[10px] text-white/40">{{ rawError }}</p>
    </template>

    <!-- deleting -->
    <template v-else-if="view.kind === 'deleting'">
      <UIcon name="i-lucide-loader-circle" class="size-6 animate-spin text-white/70" />
      <p class="text-xs text-white/80">{{ t('phones.embed.deleting') }}</p>
    </template>

    <p v-if="actionError" class="max-w-[15rem] text-[11px] text-amber-300" data-phone-action-error>{{ actionError }}</p>
  </div>
</template>

<style scoped>
.phone-screen {
  background: radial-gradient(120% 80% at 50% 20%, #1c2430 0%, #0b0f14 60%, #05070a 100%);
}
.phone-screen-btn {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  border-radius: 9999px;
  border: 1px solid rgb(255 255 255 / 0.2);
  background: rgb(255 255 255 / 0.1);
  padding: 0.35rem 0.85rem;
  font-size: 12px;
  font-weight: 500;
  color: #fff;
  transition: background-color 120ms;
}
.phone-screen-btn:hover:not(:disabled) {
  background: rgb(255 255 255 / 0.2);
}
.phone-screen-btn:disabled {
  opacity: 0.5;
  pointer-events: none;
}
.phone-screen-btn--primary {
  background: var(--ui-primary, #3b82f6);
  border-color: transparent;
}
.phone-screen-btn--danger {
  background: rgb(220 38 38 / 0.85);
  border-color: transparent;
}
.phone-power {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 4.5rem;
  height: 4.5rem;
  margin-top: 0.5rem;
  border-radius: 9999px;
  color: #fff;
  background: radial-gradient(circle at 50% 35%, rgb(255 255 255 / 0.22), rgb(255 255 255 / 0.06));
  border: 1px solid rgb(255 255 255 / 0.25);
  box-shadow: 0 0 0 6px rgb(255 255 255 / 0.04);
  transition: transform 120ms ease, background-color 120ms;
}
.phone-power:hover:not(:disabled) {
  background: var(--ui-primary, #3b82f6);
}
.phone-power:active:not(:disabled) {
  transform: scale(0.96);
}
.phone-power:disabled {
  opacity: 0.6;
}
.phone-boot-ring {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 3.75rem;
  height: 3.75rem;
  border-radius: 9999px;
  background: rgb(255 255 255 / 0.06);
  border: 1px solid rgb(255 255 255 / 0.12);
}
.phone-boot-ring--pulse {
  animation: phone-pulse 1.8s ease-in-out infinite;
}
@keyframes phone-pulse {
  0%, 100% { box-shadow: 0 0 0 0 rgb(255 255 255 / 0.12); }
  50% { box-shadow: 0 0 0 10px rgb(255 255 255 / 0); }
}
@media (prefers-reduced-motion: reduce) {
  .phone-boot-ring--pulse { animation: none; }
}
</style>
