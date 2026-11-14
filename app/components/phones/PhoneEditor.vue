<script setup lang="ts">
// "Edit widget" for a Phone element: the phone's settings, not the AI builder.
//
// A phone widget's code is a fixed module around one phone id (see
// utils/dashboard/phoneWidget), and the thing its owner wants to manage is the
// PHONE — its number (if it has one), its power, its inbox, its cost — so View.vue routes the
// prompt view here, the way it routes a website widget to EmbedEditor. There is
// deliberately no way through to the builder: the module is bound to a billed
// resource, and "Delete phone" is the way out.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { usePhones } from '~/composables/phones/usePhones'
import { phoneHasNumber } from '~/utils/phones/phoneKind'
import { knownPhoneError } from '~/utils/phones/phoneView'
import { notify } from '~/utils/notify'

const props = defineProps<{ widgetId: string; phoneId: string; widgetTitle: string }>()

const emit = defineEmits<{
  /** Show the running phone again. */
  close: []
  rename: [title: string]
  /** The phone was deleted — the host removes the widget. */
  deleted: []
}>()

const { t, locale } = useI18n({ useScope: 'global' })
const phones = usePhones()
const credits = useCredits()
const { openAccountTab } = useAccount()

const phone = computed(() => phones.get(props.phoneId))
/** No country, no number: the Android device alone — no inbox, no rent. */
const hasNumber = computed(() => !phone.value || phoneHasNumber(phone.value))
const title = ref(props.widgetTitle)
const busy = ref(false)
const confirmOpen = ref(false)
const deleteError = ref('')

function countryName(cc: string | null): string {
  if (!cc) return ''
  try {
    return new Intl.DisplayNames([locale.value], { type: 'region' }).of(cc) ?? cc
  } catch {
    return cc
  }
}

function dateOf(iso: string | null | undefined): string {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium' }).format(new Date(iso))
  } catch {
    return iso
  }
}

// A ticking clock: a computed over Date.now() alone never re-runs.
const now = ref(Date.now())
let ticker: ReturnType<typeof setInterval> | null = null

const sessionMinutes = computed(() => {
  const since = phone.value?.online_since
  if (!since || (phone.value?.status !== 'online' && phone.value?.status !== 'starting')) return null
  return Math.max(0, Math.floor((now.value - Date.parse(since)) / 60_000))
})

/** The phone's problem in words (the raw code only when it is not a known one). */
const errorText = computed(() => {
  const code = phone.value?.error
  if (!code) return ''
  const known = knownPhoneError(code)
  return known ? t(`phones.embed.errors.${known}`) : code
})

const lastSaved = computed(() => dateTimeOf(phone.value?.last_saved_at))

function dateTimeOf(iso: string | null | undefined): string {
  if (!iso) return ''
  try {
    return new Intl.DateTimeFormat(locale.value, { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso))
  } catch {
    return iso
  }
}

const deleteBody = computed(() => (hasNumber.value ? t('phones.editor.deleteBody') : t('phones.editor.deleteBodyDevice')))

// Power is an intent: on while setting up or saving boots when it can; off also
// cancels a start that is still pending.
const canPowerOn = computed(() => !!phone.value && ['ready', 'provisioning', 'stopping'].includes(phone.value.status) && phone.value.power !== 'on' && !busy.value)
const canPowerOff = computed(() => !!phone.value && phone.value.power === 'on' && phone.value.status !== 'error' && phone.value.status !== 'deleting' && !busy.value)

function failure(err: unknown, fallbackKey: string): string {
  const code = (err as { code?: string } | null)?.code
  const known = ['insufficient_credits', 'online_limit', 'no_slots', 'plan_required', 'rent_unpaid', 'not_ready', 'not_found']
  return code && known.includes(code) ? t(`phones.actionErrors.${code}`) : t(fallbackKey)
}

async function setPower(on: boolean): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await phones.power(props.phoneId, on)
  } catch (err) {
    notify({ level: 'error', title: failure(err, 'phones.powerFailed'), force: true })
  } finally {
    busy.value = false
  }
}

async function retry(): Promise<void> {
  if (busy.value) return
  busy.value = true
  try {
    await phones.retry(props.phoneId)
  } catch (err) {
    notify({ level: 'error', title: failure(err, 'phones.retryFailed'), force: true })
  } finally {
    busy.value = false
  }
}

async function copyNumber(): Promise<void> {
  const number = phone.value?.phone_number
  if (!number) return
  try {
    await navigator.clipboard.writeText(number)
    notify({ level: 'info', title: t('phones.editor.copied'), force: true })
  } catch {
    // Clipboard refused (insecure context): the number is on screen to select.
  }
}

async function confirmDelete(): Promise<void> {
  confirmOpen.value = false
  if (busy.value) return
  busy.value = true
  deleteError.value = ''
  try {
    await phones.remove(props.phoneId)
    emit('deleted')
  } catch (err) {
    deleteError.value = failure(err, 'phones.editor.deleteFailed')
  } finally {
    busy.value = false
  }
}

function commitTitle(): void {
  const next = title.value.trim()
  if (next && next !== props.widgetTitle) emit('rename', next)
}

onMounted(() => {
  ticker = setInterval(() => { now.value = Date.now() }, 15_000)
  void phones.ensure(props.phoneId).then((row) => {
    if (!row || phoneHasNumber(row)) void phones.loadMessages(props.phoneId)
  })
  void credits.load()
})

onBeforeUnmount(() => {
  if (ticker) clearInterval(ticker)
})
</script>

<template>
  <div class="flex h-full min-h-0 w-full flex-1 flex-col overflow-y-auto overscroll-contain px-3 py-3 text-left" data-phone-editor>
    <div class="mb-2 flex items-center justify-between gap-2">
      <div class="flex items-center gap-1.5">
        <UIcon name="i-lucide-smartphone" class="size-4 text-dimmed" />
        <h3 class="text-sm font-semibold tracking-tight text-highlighted">{{ t('phones.editor.title') }}</h3>
      </div>
      <button
        type="button"
        class="flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium text-muted transition-colors hover:bg-elevated/70 hover:text-highlighted focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
        @click="emit('close')"
      >
        <UIcon name="i-lucide-layout-dashboard" class="size-3.5" />
        {{ t('phones.editor.back') }}
      </button>
    </div>

    <!-- Status + number -->
    <section class="mb-3 rounded-lg border border-default bg-elevated/30 p-2.5">
      <div class="flex items-center justify-between gap-2">
        <span class="text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.editor.status') }}</span>
        <UBadge v-if="phone" size="xs" variant="soft" :color="phone.status === 'online' ? 'success' : phone.status === 'error' || phone.status === 'suspended' ? 'error' : 'neutral'">
          {{ t(`phones.status.${phone.status}`) }}
        </UBadge>
      </div>
      <div v-if="!hasNumber" class="mt-1.5 flex items-center gap-2" data-phone-device-only>
        <UIcon name="i-simple-icons-android" class="size-4 shrink-0 text-muted" />
        <div class="min-w-0">
          <p class="text-sm font-semibold text-highlighted">{{ t('phones.editor.deviceOnly') }}</p>
          <p class="text-[11px] text-muted">{{ t('phones.editor.noNumber') }}</p>
        </div>
      </div>
      <div v-else class="mt-1.5 flex items-center justify-between gap-2">
        <div class="min-w-0">
          <p class="text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.editor.number') }}</p>
          <p class="truncate text-sm font-semibold text-highlighted" data-phone-number>{{ phone?.phone_number ?? t('phones.embed.noNumberYet') }}</p>
          <p class="text-[11px] text-muted">{{ phone ? countryName(phone.country_code) : '' }}</p>
        </div>
        <UButton
          icon="i-lucide-copy"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :disabled="!phone?.phone_number"
          :aria-label="t('phones.editor.copyNumber')"
          @click="copyNumber"
        />
      </div>
      <div v-if="errorText" class="mt-1.5 flex items-start justify-between gap-2">
        <p class="text-[11px] text-error" data-phone-editor-error>{{ errorText }}</p>
        <UButton v-if="phone?.status === 'error'" size="xs" color="neutral" variant="soft" icon="i-lucide-rotate-ccw" :disabled="busy" @click="retry">{{ t('phones.embed.retry') }}</UButton>
      </div>
      <p v-if="lastSaved" class="mt-1 flex items-center gap-1 text-[11px] text-muted">
        <UIcon name="i-lucide-shield-check" class="size-3 text-success" />
        {{ t('phones.editor.lastSaved', { date: lastSaved }) }}
      </p>
    </section>

    <!-- Power -->
    <section class="mb-3 flex items-center justify-between gap-2 rounded-lg border border-default bg-elevated/30 p-2.5">
      <span class="text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.editor.power') }}</span>
      <div class="flex items-center gap-1.5">
        <UButton size="xs" color="neutral" variant="soft" icon="i-lucide-power-off" :disabled="!canPowerOff" @click="setPower(false)">{{ t('phones.embed.powerOff') }}</UButton>
        <UButton size="xs" color="primary" icon="i-lucide-power" :disabled="!canPowerOn" @click="setPower(true)">{{ t('phones.embed.powerOn') }}</UButton>
      </div>
    </section>

    <!-- Inbox (a number receives texts; the device alone has none) -->
    <section v-if="hasNumber" class="mb-3 rounded-lg border border-default bg-elevated/30 p-2.5">
      <p class="mb-1.5 text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.editor.inbox') }}</p>
      <PhonesPhoneInbox :phone-id="phoneId" />
      <p class="mt-1.5 text-[10px] text-dimmed">{{ t('phones.editor.resendQueued') }}</p>
    </section>

    <!-- Usage -->
    <section class="mb-3 rounded-lg border border-default bg-elevated/30 p-2.5">
      <p class="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.editor.usage') }}</p>
      <p class="text-xs text-highlighted">{{ sessionMinutes === null ? t('phones.editor.notRunning') : t('phones.editor.sessionMinutes', { minutes: sessionMinutes }) }}</p>
      <p v-if="phone?.rent_paid_until" class="text-[11px] text-muted">{{ t('phones.editor.rentPaidUntil', { date: dateOf(phone.rent_paid_until) }) }}</p>
      <p class="text-[11px] text-muted">{{ t('phones.editor.credits', { credits: credits.available.value.toLocaleString() }) }}</p>
      <button type="button" class="mt-1 text-[11px] font-medium text-primary underline-offset-2 hover:underline" @click="openAccountTab('usage')">{{ t('phones.editor.usageTab') }}</button>
    </section>

    <!-- Settings -->
    <section class="mb-3 rounded-lg border border-default bg-elevated/30 p-2.5">
      <p class="mb-1 text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.editor.settings') }}</p>
      <label class="flex flex-col gap-1">
        <span class="text-[11px] text-muted">{{ t('phones.editor.titleLabel') }}</span>
        <input
          v-model="title"
          type="text"
          class="w-full rounded-lg border border-default bg-elevated/40 px-2.5 py-1.5 text-xs text-highlighted outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          @change="commitTitle"
          @keydown.enter.prevent="commitTitle"
        >
      </label>
    </section>

    <!-- Danger zone -->
    <section class="rounded-lg border border-error/40 bg-error/5 p-2.5">
      <p class="mb-1 text-[10px] font-medium uppercase tracking-wide text-error">{{ t('phones.editor.danger') }}</p>
      <p class="mb-2 text-[11px] leading-relaxed text-muted">{{ deleteBody }}</p>
      <UButton size="xs" color="error" variant="soft" icon="i-lucide-trash-2" :disabled="busy" @click="confirmOpen = true">{{ t('phones.editor.delete') }}</UButton>
      <p v-if="deleteError" class="mt-1 text-[11px] text-error">{{ deleteError }}</p>
    </section>

    <UiConfirmModal
      :open="confirmOpen"
      :title="t('phones.editor.delete')"
      :description="deleteBody"
      :confirm-label="t('phones.editor.deleteConfirm')"
      confirm-icon="i-lucide-trash-2"
      @update:open="confirmOpen = $event"
      @confirm="confirmDelete"
    />
  </div>
</template>
