<script setup lang="ts">
// The "Add a phone" flow inside the empty-widget hero: pick a country, read and
// accept the terms, create. Two steps, inline, in the box the phone will live in.
//
// What it decides is only what to OFFER. The server re-checks the plan, the caps
// and the balance on POST /api/phones, so a stale tier here costs nothing but a
// clearer refusal.
import { computed, onMounted, ref } from 'vue'
import { usePhoneAccess } from '~/composables/phones/usePhoneAccess'
import { PhoneApiError, usePhones, type PhoneCountry } from '~/composables/phones/usePhones'

const props = defineProps<{ widgetId: string; disabled?: boolean }>()

const emit = defineEmits<{
  /** The phone exists; the hero writes the starter code and reshapes the box. */
  created: [{ id: string; countryCode: string; countryName: string }]
  cancel: []
}>()

const { t, tm, rt, locale } = useI18n({ useScope: 'global' })
const phones = usePhones()
const access = usePhoneAccess()
const auth = useAuth()
const { openAuth } = useAuthModal()

const step = ref<'country' | 'terms'>('country')
const countries = ref<PhoneCountry[]>([])
const termsVersion = ref('')
const minuteCredits = ref(0)
const loadingCountries = ref(false)
const countriesError = ref(false)
const selected = ref('')
const accepted = ref(false)
const submitting = ref(false)
const error = ref('')

const requiredPlan = computed(() => access.planName('create'))

const termsParagraphs = computed<string[]>(() => {
  const raw = tm('phones.terms.body') as unknown
  if (!Array.isArray(raw)) return []
  return raw.map((p) => rt(p as never)).filter((s): s is string => typeof s === 'string' && s.length > 0)
})

function countryName(cc: string): string {
  try {
    return new Intl.DisplayNames([locale.value], { type: 'region' }).of(cc) ?? cc
  } catch {
    return cc
  }
}

function flagOf(cc: string): string {
  return cc
    .toUpperCase()
    .replace(/./g, (c) => String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65))
}

function priceOf(cents: number): string {
  try {
    return new Intl.NumberFormat(locale.value, { style: 'currency', currency: 'USD' }).format(cents / 100)
  } catch {
    return `$${(cents / 100).toFixed(2)}`
  }
}

const options = computed(() =>
  countries.value.map((c) => ({
    cc: c.cc,
    label: `${flagOf(c.cc)} ${countryName(c.cc)} · ${c.available ? t('phones.create.monthly', { price: priceOf(c.monthlyCents) }) : t('phones.create.unavailable')}`,
    disabled: !c.available
  }))
)

const selectedCountry = computed(() => countries.value.find((c) => c.cc === selected.value) ?? null)

async function loadCountries(force = false): Promise<void> {
  loadingCountries.value = true
  countriesError.value = false
  try {
    const res = await phones.countries(force)
    countries.value = res.countries
    termsVersion.value = res.termsVersion
    minuteCredits.value = res.minuteCredits
    if (!selected.value) selected.value = res.countries.find((c) => c.available)?.cc ?? ''
  } catch (err) {
    countriesError.value = true
    if (err instanceof PhoneApiError && err.code === 'not_configured') error.value = t('phones.create.errors.notConfigured')
  } finally {
    loadingCountries.value = false
  }
}

function next(): void {
  if (!selectedCountry.value?.available) return
  step.value = 'terms'
}

function errorFor(err: unknown): string {
  if (err instanceof PhoneApiError) {
    switch (err.code) {
      case 'plan_required':
        return t('phones.create.errors.planRequired', { tier: requiredPlan.value })
      case 'not_configured':
        return t('phones.create.errors.notConfigured')
      case 'phone_limit':
        return t('phones.create.errors.capReached')
      case 'insufficient_credits':
        return t('phones.create.errors.insufficientCredits')
      default:
        return t('phones.create.errors.generic')
    }
  }
  return t('phones.create.errors.generic')
}

async function submit(): Promise<void> {
  if (submitting.value || !accepted.value || !selectedCountry.value) return
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  submitting.value = true
  error.value = ''
  try {
    const row = await phones.create({ countryCode: selectedCountry.value.cc, termsVersion: termsVersion.value })
    emit('created', { id: row.id, countryCode: row.country_code, countryName: countryName(row.country_code) })
  } catch (err) {
    error.value = errorFor(err)
  } finally {
    submitting.value = false
  }
}

onMounted(() => {
  if (access.tierAllows.value) void loadCountries()
})
</script>

<template>
  <div class="phone-create flex w-full max-w-[20rem] flex-col items-center gap-2 text-center" data-phone-create>
    <!-- Locked: the plan does not include phones. -->
    <div v-if="!access.tierAllows.value" class="flex flex-col items-center gap-2 py-1">
      <ThemesTierMark tier="sponsor" :size="22" />
      <p class="text-xs font-semibold text-highlighted">{{ t('phones.locked.title', { tier: requiredPlan }) }}</p>
      <p class="max-w-[14rem] text-[11px] leading-relaxed text-muted">{{ t('phones.locked.body') }}</p>
      <div class="flex items-center gap-1.5">
        <button type="button" class="phone-create-btn" @click="emit('cancel')">{{ t('phones.create.cancel') }}</button>
        <button type="button" class="phone-create-btn phone-create-btn--primary" @click="access.promptUpgrade()">{{ t('phones.locked.seePlans') }}</button>
      </div>
    </div>

    <!-- At the cap. -->
    <div v-else-if="access.atCap.value" class="flex flex-col items-center gap-2 py-1">
      <UIcon name="i-lucide-smartphone" class="size-5 text-dimmed" />
      <p class="max-w-[14rem] text-[11px] leading-relaxed text-muted">{{ t('phones.locked.cap', { count: access.cap.value }) }}</p>
      <button type="button" class="phone-create-btn" @click="emit('cancel')">{{ t('phones.create.cancel') }}</button>
    </div>

    <!-- Step 1: country. -->
    <template v-else-if="step === 'country'">
      <div class="flex flex-col items-center gap-0.5">
        <UIcon name="i-lucide-smartphone" class="size-5 text-dimmed" />
        <h4 class="text-xs font-semibold text-highlighted">{{ t('phones.create.title') }}</h4>
        <p class="text-[11px] leading-relaxed text-muted">{{ t('phones.create.subtitle') }}</p>
      </div>
      <label class="flex w-full flex-col gap-1 text-left">
        <span class="text-[10px] font-medium uppercase tracking-wide text-muted">{{ t('phones.create.countryLabel') }}</span>
        <select
          v-model="selected"
          class="w-full rounded-lg border border-default bg-elevated/40 px-2.5 py-1.5 text-xs text-highlighted outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :disabled="loadingCountries || disabled"
          :aria-label="t('phones.create.countryLabel')"
        >
          <option v-if="!options.length" value="" disabled>{{ loadingCountries ? t('phones.create.countriesLoading') : t('phones.create.countryPlaceholder') }}</option>
          <option v-for="o in options" :key="o.cc" :value="o.cc" :disabled="o.disabled">{{ o.label }}</option>
        </select>
      </label>
      <p v-if="minuteCredits" class="text-[10px] text-muted">{{ t('phones.create.perMinute', { credits: minuteCredits.toLocaleString() }) }}</p>
      <p v-if="countriesError" class="text-[11px] text-error">
        {{ error || t('phones.create.countriesError') }}
        <button type="button" class="ml-1 underline" @click="loadCountries(true)">{{ t('phones.create.retry') }}</button>
      </p>
      <div class="flex items-center gap-1.5">
        <button type="button" class="phone-create-btn" :disabled="submitting" @click="emit('cancel')">{{ t('phones.create.cancel') }}</button>
        <button type="button" class="phone-create-btn phone-create-btn--primary" :disabled="!selectedCountry?.available || disabled" @click="next">{{ t('phones.create.next') }}</button>
      </div>
    </template>

    <!-- Step 2: terms. -->
    <template v-else>
      <h4 class="text-xs font-semibold text-highlighted">{{ t('phones.terms.title') }}</h4>
      <div class="phone-create-terms max-h-32 w-full overflow-y-auto overscroll-contain rounded-lg border border-default bg-elevated/30 px-2.5 py-2 text-left">
        <p v-for="(p, i) in termsParagraphs" :key="i" class="mb-1.5 text-[11px] leading-relaxed text-muted last:mb-0">{{ p }}</p>
      </div>
      <label class="flex items-center gap-1.5 text-[11px] text-highlighted">
        <input v-model="accepted" type="checkbox" class="size-3.5 accent-primary" :disabled="submitting">
        {{ t('phones.create.accept') }}
      </label>
      <p v-if="error" class="text-[11px] text-error">{{ error }}</p>
      <div class="flex items-center gap-1.5">
        <button type="button" class="phone-create-btn" :disabled="submitting" @click="step = 'country'">{{ t('phones.create.back') }}</button>
        <button
          type="button"
          class="phone-create-btn phone-create-btn--primary"
          :disabled="!accepted || submitting || disabled"
          @click="submit"
        >
          {{ submitting ? t('phones.create.creating') : t('phones.create.confirm') }}
        </button>
      </div>
      <button
        v-if="error && error === t('phones.create.errors.planRequired', { tier: requiredPlan })"
        type="button"
        class="phone-create-btn"
        @click="access.promptUpgrade()"
      >
        {{ t('phones.locked.seePlans') }}
      </button>
    </template>
  </div>
</template>

<style scoped>
.phone-create-btn {
  border-radius: 9999px;
  padding: 0.25rem 0.75rem;
  font-size: 11px;
  font-weight: 500;
  color: var(--ui-text-muted);
  transition: background-color 120ms, color 120ms;
}
.phone-create-btn:hover:not(:disabled) {
  background: color-mix(in oklab, var(--ui-bg-elevated) 70%, transparent);
  color: var(--ui-text-highlighted);
}
.phone-create-btn:disabled {
  opacity: 0.5;
  pointer-events: none;
}
.phone-create-btn--primary {
  background: var(--ui-primary);
  color: var(--ui-bg);
}
.phone-create-btn--primary:hover:not(:disabled) {
  background: var(--ui-primary);
  color: var(--ui-bg);
  opacity: 0.9;
}
</style>
