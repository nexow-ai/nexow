<script setup lang="ts">
// The "Add a phone" flow inside the empty-widget hero, inline in the box the phone
// will live in: choose what to make — a phone WITH a real number, or just the
// cloud Android device — then (numbers only) a country, then read and accept the
// terms and create. The device-only path skips the country and the monthly rent.
//
// What it decides is only what to OFFER. The server re-checks the plan, the caps
// and the balance on POST /api/phones, so a stale tier here costs nothing but a
// clearer refusal.
import { computed, onMounted, ref } from 'vue'
import { PHONE_TERMS_VERSION } from '~/billing/phoneTiers'
import { usePhoneAccess } from '~/composables/phones/usePhoneAccess'
import { PhoneApiError, usePhones, type PhoneCountry } from '~/composables/phones/usePhones'

const props = defineProps<{ widgetId: string; disabled?: boolean }>()

interface PhoneCreated {
  id: string
  /** False for the Android device alone: no country, no number. */
  withNumber: boolean
  countryCode: string | null
  countryName: string | null
}

type PhoneKind = 'number' | 'device'

const emit = defineEmits<{
  /** The phone exists; the hero writes the starter code and reshapes the box. */
  created: [PhoneCreated]
  cancel: []
}>()

const { t, tm, rt, locale } = useI18n({ useScope: 'global' })
const phones = usePhones()
const access = usePhoneAccess()
const auth = useAuth()
const { openAuth } = useAuthModal()
const { openPlansSection } = useAccount()

const step = ref<'kind' | 'country' | 'terms'>('kind')
const kind = ref<PhoneKind>('number')
const countries = ref<PhoneCountry[]>([])
const numbersAvailable = ref(false)
const termsVersion = ref('')
const minuteCredits = ref(0)
const googlePlay = ref(false)
const loadingCountries = ref(false)
const countriesError = ref(false)
/** `cc:type` — a country can be offered as both a local and a mobile number. */
const selected = ref('')
/** What the last error invites the user to do about it. */
const errorAction = ref<'topUp' | 'plans' | null>(null)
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

const keyOf = (c: PhoneCountry) => `${c.cc}:${c.type}`

/** Open countries first, then the ones waiting on paperwork; A→Z inside each. */
const options = computed(() =>
  [...countries.value]
    .sort((a, b) => Number(b.available) - Number(a.available) || countryName(a.cc).localeCompare(countryName(b.cc), locale.value))
    .map((c) => ({
      key: keyOf(c),
      cc: c.cc,
      flag: flagOf(c.cc),
      name: countryName(c.cc),
      type: t(`phones.create.numberType.${c.type}`),
      price: c.monthlyCents > 0 ? t('phones.create.monthly', { price: priceOf(c.monthlyCents) }) : '',
      available: c.available,
      instant: c.instant !== false,
      note: c.available ? '' : t(`phones.create.reason.${c.reason ?? 'sold_out'}`)
    }))
)

const selectedCountry = computed(() => countries.value.find((c) => keyOf(c) === selected.value) ?? null)

/** Numbers can be offered: the deployment sells them and some country is open. */
const numberOffered = computed(() => numbersAvailable.value && countries.value.some((c) => c.available))

/** "from $1.15/month" — the cheapest open country, for the kind card. */
const cheapestMonthly = computed(() => {
  const open = countries.value.filter((c) => c.available && c.monthlyCents > 0)
  if (!open.length) return ''
  return priceOf(Math.min(...open.map((c) => c.monthlyCents)))
})

// The device alone needs nothing from the countries call: when it fails, the
// terms version this build knows is the one the server checks.
const kindReady = computed(() =>
  !loadingCountries.value && (kind.value === 'device' || (numberOffered.value && !!termsVersion.value))
)

async function loadCountries(force = false): Promise<void> {
  loadingCountries.value = true
  countriesError.value = false
  try {
    const res = await phones.countries(force)
    countries.value = res.countries
    numbersAvailable.value = res.numbersAvailable
    termsVersion.value = res.termsVersion
    minuteCredits.value = res.minuteCredits
    googlePlay.value = !!res.googlePlay
    if (!selected.value) {
      const first = res.countries.find((c) => c.available)
      selected.value = first ? keyOf(first) : ''
    }
    // Nothing to buy a number with: preselect the device rather than a dead card.
    if (!numberOffered.value) kind.value = 'device'
  } catch (err) {
    countriesError.value = true
    kind.value = 'device'
    if (!termsVersion.value) termsVersion.value = PHONE_TERMS_VERSION
    if (err instanceof PhoneApiError && err.code === 'not_configured') error.value = t('phones.create.errors.notConfigured')
  } finally {
    loadingCountries.value = false
  }
}

function chooseKind(): void {
  if (!kindReady.value) return
  error.value = ''
  step.value = kind.value === 'number' ? 'country' : 'terms'
}

function next(): void {
  if (!selectedCountry.value?.available) return
  step.value = 'terms'
}

function backFromTerms(): void {
  error.value = ''
  step.value = kind.value === 'number' ? 'country' : 'kind'
}

function errorFor(err: unknown): string {
  errorAction.value = null
  if (err instanceof PhoneApiError) {
    switch (err.code) {
      case 'plan_required':
        errorAction.value = 'plans'
        return t('phones.create.errors.planRequired', { tier: requiredPlan.value })
      case 'not_configured':
        return t('phones.create.errors.notConfigured')
      case 'phone_limit':
        return t('phones.create.errors.capReached')
      case 'insufficient_credits':
        errorAction.value = 'topUp'
        return kind.value === 'device' ? t('phones.create.errors.insufficientCreditsDevice') : t('phones.create.errors.insufficientCredits')
      case 'numbers_not_configured':
        return t('phones.create.errors.numbersNotConfigured')
      case 'country_unavailable':
        return t('phones.embed.errors.country_unavailable')
      default:
        return t('phones.create.errors.generic')
    }
  }
  return t('phones.create.errors.generic')
}

async function submit(): Promise<void> {
  if (submitting.value || !accepted.value) return
  const withNumber = kind.value === 'number'
  if (withNumber && !selectedCountry.value) return
  if (!auth.isAuthenticated.value) {
    openAuth('email')
    return
  }
  submitting.value = true
  error.value = ''
  try {
    const row = withNumber && selectedCountry.value
      ? await phones.create({ withNumber: true, countryCode: selectedCountry.value.cc, numberType: selectedCountry.value.type, termsVersion: termsVersion.value })
      : await phones.create({ withNumber: false, termsVersion: termsVersion.value || PHONE_TERMS_VERSION })
    const cc = row.country_code ?? null
    emit('created', { id: row.id, withNumber: !!cc, countryCode: cc, countryName: cc ? countryName(cc) : null })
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

    <!-- Step 1: what to make — a phone with a number, or the device alone. -->
    <template v-else-if="step === 'kind'">
      <div class="flex flex-col items-center gap-0.5">
        <UIcon name="i-lucide-smartphone" class="size-5 text-dimmed" />
        <h4 class="text-xs font-semibold text-highlighted">{{ t('phones.create.title') }}</h4>
        <p class="text-[11px] leading-relaxed text-muted">{{ t('phones.create.kindSubtitle') }}</p>
      </div>
      <div class="flex w-full flex-col gap-1.5" role="radiogroup" :aria-label="t('phones.create.title')">
        <button
          type="button"
          role="radio"
          class="phone-create-kind"
          :class="{ 'phone-create-kind--on': kind === 'number' }"
          :aria-checked="kind === 'number'"
          :disabled="!numberOffered || submitting || disabled"
          data-phone-kind="number"
          @click="kind = 'number'"
        >
          <UIcon name="i-lucide-smartphone" class="size-4 shrink-0 text-highlighted" />
          <span class="flex min-w-0 flex-col">
            <span class="text-xs font-semibold text-highlighted">{{ t('phones.create.kind.number.title') }}</span>
            <span class="text-[10px] leading-snug text-muted">
              {{ loadingCountries
                ? t('phones.create.countriesLoading')
                : numberOffered
                  ? (cheapestMonthly ? t('phones.create.kind.number.bodyFrom', { price: cheapestMonthly }) : t('phones.create.kind.number.body'))
                  : t('phones.create.kind.number.unavailable') }}
            </span>
          </span>
        </button>
        <button
          type="button"
          role="radio"
          class="phone-create-kind"
          :class="{ 'phone-create-kind--on': kind === 'device' }"
          :aria-checked="kind === 'device'"
          :disabled="submitting || disabled"
          data-phone-kind="device"
          @click="kind = 'device'"
        >
          <UIcon name="i-simple-icons-android" class="size-4 shrink-0 text-highlighted" />
          <span class="flex min-w-0 flex-col">
            <span class="text-xs font-semibold text-highlighted">{{ t('phones.create.kind.device.title') }}</span>
            <span class="text-[10px] leading-snug text-muted">{{ t('phones.create.kind.device.body') }}</span>
            <span class="mt-0.5 flex flex-wrap gap-1">
              <span class="phone-create-tag"><UIcon name="i-lucide-hard-drive" class="size-2.5" />{{ t('phones.create.tags.persistent') }}</span>
              <span v-if="googlePlay" class="phone-create-tag"><UIcon name="i-simple-icons-googleplay" class="size-2.5" />{{ t('phones.create.tags.googlePlay') }}</span>
            </span>
          </span>
        </button>
      </div>
      <p v-if="minuteCredits" class="text-[10px] text-muted">{{ t('phones.create.perMinute', { credits: minuteCredits.toLocaleString() }) }}</p>
      <p v-if="countriesError" class="text-[11px] text-muted">
        {{ error || t('phones.create.countriesErrorDevice') }}
        <button type="button" class="ml-1 underline" @click="loadCountries(true)">{{ t('phones.create.retry') }}</button>
      </p>
      <div class="flex items-center gap-1.5">
        <button type="button" class="phone-create-btn" :disabled="submitting" @click="emit('cancel')">{{ t('phones.create.cancel') }}</button>
        <button type="button" class="phone-create-btn phone-create-btn--primary" :disabled="!kindReady || disabled" @click="chooseKind">{{ t('phones.create.next') }}</button>
      </div>
    </template>

    <!-- Step 2 (numbers only): the country. -->
    <template v-else-if="step === 'country'">
      <div class="flex flex-col items-center gap-0.5">
        <UIcon name="i-lucide-smartphone" class="size-5 text-dimmed" />
        <h4 class="text-xs font-semibold text-highlighted">{{ t('phones.create.countryTitle') }}</h4>
        <p class="text-[11px] leading-relaxed text-muted">{{ t('phones.create.subtitle') }}</p>
      </div>
      <div class="flex max-h-44 w-full flex-col gap-1 overflow-y-auto overscroll-contain text-left" role="radiogroup" :aria-label="t('phones.create.countryLabel')">
        <p v-if="!options.length" class="text-[11px] text-muted">{{ loadingCountries ? t('phones.create.countriesLoading') : t('phones.create.countryPlaceholder') }}</p>
        <button
          v-for="o in options"
          :key="o.key"
          type="button"
          role="radio"
          class="phone-create-kind"
          :class="{ 'phone-create-kind--on': selected === o.key }"
          :aria-checked="selected === o.key"
          :disabled="!o.available || disabled"
          :data-phone-country="o.key"
          @click="selected = o.key"
        >
          <span class="text-base leading-none">{{ o.flag }}</span>
          <span class="flex min-w-0 flex-1 flex-col">
            <span class="truncate text-xs font-semibold text-highlighted">{{ o.name }}</span>
            <span class="text-[10px] text-muted">{{ o.type }}<template v-if="o.price"> · {{ o.price }}</template></span>
          </span>
          <span v-if="o.available && o.instant" class="phone-create-tag phone-create-tag--ok">{{ t('phones.create.instant') }}</span>
          <span v-else-if="!o.available" class="shrink-0 text-[10px] text-dimmed">{{ o.note }}</span>
        </button>
      </div>
      <p class="text-[10px] leading-snug text-dimmed">{{ t('phones.create.virtualNote') }}</p>
      <p v-if="minuteCredits" class="text-[10px] text-muted">{{ t('phones.create.perMinute', { credits: minuteCredits.toLocaleString() }) }}</p>
      <div class="flex items-center gap-1.5">
        <button type="button" class="phone-create-btn" :disabled="submitting" @click="step = 'kind'">{{ t('phones.create.back') }}</button>
        <button type="button" class="phone-create-btn phone-create-btn--primary" :disabled="!selectedCountry?.available || disabled" @click="next">{{ t('phones.create.next') }}</button>
      </div>
    </template>

    <!-- Last step: terms. -->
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
        <button type="button" class="phone-create-btn" :disabled="submitting" @click="backFromTerms">{{ t('phones.create.back') }}</button>
        <button
          type="button"
          class="phone-create-btn phone-create-btn--primary"
          :disabled="!accepted || submitting || disabled"
          @click="submit"
        >
          {{ submitting ? t('phones.create.creating') : kind === 'device' ? t('phones.create.confirmDevice') : t('phones.create.confirm') }}
        </button>
      </div>
      <button v-if="error && errorAction === 'plans'" type="button" class="phone-create-btn" @click="access.promptUpgrade()">
        {{ t('phones.locked.seePlans') }}
      </button>
      <button v-else-if="error && errorAction === 'topUp'" type="button" class="phone-create-btn" @click="openPlansSection('packs')">
        {{ t('phones.embed.suspended.topUp') }}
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
.phone-create-kind {
  display: flex;
  align-items: center;
  gap: 0.625rem;
  width: 100%;
  border-radius: 0.625rem;
  border: 1px solid var(--ui-border);
  background: color-mix(in oklab, var(--ui-bg-elevated) 30%, transparent);
  padding: 0.5rem 0.625rem;
  text-align: left;
  transition: border-color 120ms, background-color 120ms;
}
.phone-create-kind:hover:not(:disabled) {
  background: color-mix(in oklab, var(--ui-bg-elevated) 60%, transparent);
}
.phone-create-kind:focus-visible {
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in oklab, var(--ui-primary) 60%, transparent);
}
.phone-create-kind--on {
  border-color: var(--ui-primary);
  background: color-mix(in oklab, var(--ui-primary) 10%, transparent);
}
.phone-create-kind:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.phone-create-tag {
  display: inline-flex;
  align-items: center;
  gap: 0.2rem;
  border-radius: 9999px;
  background: color-mix(in oklab, var(--ui-bg-elevated) 80%, transparent);
  padding: 0.05rem 0.4rem;
  font-size: 9px;
  font-weight: 600;
  color: var(--ui-text-muted);
}
.phone-create-tag--ok {
  background: color-mix(in oklab, var(--ui-success) 15%, transparent);
  color: var(--ui-success);
}
.phone-create-btn--primary:hover:not(:disabled) {
  background: var(--ui-primary);
  color: var(--ui-bg);
  opacity: 0.9;
}
</style>
