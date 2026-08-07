<script setup lang="ts">
// The location guard + vault step-up — the SPONSOR controls.
//
// Location guard: name the countries your account may connect from, and every
// authenticated request from anywhere else is refused server-side
// (server/middleware/1.ipblock.ts) and the device revoked. This is the strongest
// control on the page, so the UI spends most of its space on the two ways it can
// go wrong:
//
//   * it needs two-factor first, because the ONLY exemption from a refused country
//     is the policy route on a session that has cleared the second factor. Without
//     a factor to step up with, an unplanned trip would be a permanent lockout.
//   * arming it from a country you did not include is refused (409) rather than
//     saved. The server checks; this just explains before it happens.
//
// It fails OPEN on an unplaceable address on purpose — a VPN is not evidence of an
// intruder, and refusing every un-CDN'd request would lock people out for using
// one. The panel says so, because a guard whose limits are hidden gets trusted for
// things it doesn't do.
//
// Vault step-up: with it on, the cloud secrets vault refuses any session that has
// not cleared the second factor, even a perfectly valid one. That is the control
// that makes a stolen password worth nothing against your stored API keys.
import { computed, ref } from 'vue'
import { MAX_ALLOWED_COUNTRIES } from '~/utils/security/securityContract'
import { COUNTRIES, countryFlagEmoji, countryName } from '~/utils/profile/country'
import { notify } from '~/utils/notify'

const { t } = useI18n({ useScope: 'global' })
const security = useSecurityCenter()
const mfa = useMfa()
const { has, promptUpgrade } = usePremiumUi()

const saving = ref(false)
// The picker is a one-shot: choosing a country commits it and clears the field,
// so the control never holds a value of its own. `undefined` (not null) is what
// USelectMenu treats as "nothing selected".
const picking = ref<string | undefined>(undefined)

const entitled = computed(() => has('sponsor'))
const allowed = computed(() => security.policy.value.allowedCountries)
const armed = computed(() => allowed.value.length > 0)
const stepUp = computed(() => security.policy.value.requireMfaForVault)
/** Stored but not enforced — the plan no longer reaches these controls. */
const dormant = computed(() => (armed.value || stepUp.value) && security.serverTier.value !== 'sponsor')

const options = computed(() =>
  COUNTRIES.filter(([code]) => !allowed.value.includes(code)).map(([code, name]) => ({
    value: code,
    label: `${countryFlagEmoji(code)} ${name}`
  }))
)

const atCap = computed(() => allowed.value.length >= MAX_ALLOWED_COUNTRIES)

async function commit(countries: string[]): Promise<void> {
  if (saving.value) return
  if (!entitled.value) {
    promptUpgrade()
    return
  }
  saving.value = true
  const { error, data } = await security.savePolicy({ allowedCountries: countries })
  saving.value = false
  if (!error) return
  // The two refusals worth their own message: "you have no second factor" and
  // "this would lock you out". Both come back as 409 with a marker.
  const detail = data as { needsMfa?: boolean; lockout?: boolean; country?: string } | undefined
  notify({
    level: 'error',
    title: detail?.needsMfa
      ? t('account.security.location.needsMfaTitle')
      : detail?.lockout
        ? t('account.security.location.lockoutTitle', { country: countryName(detail.country) ?? detail.country })
        : t('account.security.location.saveFailed'),
    description: error,
    duration: 0
  })
}

function addCountry(code: string | undefined): void {
  if (!code || allowed.value.includes(code) || atCap.value) return
  picking.value = undefined
  void commit([...allowed.value, code])
}

function removeCountry(code: string): void {
  void commit(allowed.value.filter((c) => c !== code))
}

function disarm(): void {
  void commit([])
}

async function toggleStepUp(next: boolean): Promise<void> {
  if (saving.value) return
  if (!entitled.value) {
    promptUpgrade()
    return
  }
  saving.value = true
  const { error } = await security.savePolicy({ requireMfaForVault: next })
  saving.value = false
  if (error) notify({ level: 'error', title: t('account.security.location.saveFailed'), description: error })
}
</script>

<template>
  <ThemesTierGate tier="sponsor" :title="t('account.security.location.title')">
    <div class="flex flex-col gap-3">
      <p class="text-[11px] leading-relaxed text-dimmed">{{ t('account.security.location.description') }}</p>

      <p
        v-if="dormant"
        class="flex items-start gap-1.5 rounded-md border border-warning/40 bg-warning/5 p-2 text-[11px] text-dimmed"
      >
        <UIcon name="i-lucide-pause" class="mt-0.5 size-3 shrink-0 text-warning" />
        <span>{{ t('account.security.location.dormant') }}</span>
      </p>

      <!-- Prerequisite, stated before the control rather than as an error after it. -->
      <p
        v-else-if="!mfa.enrolled.value"
        class="flex items-start gap-1.5 rounded-md border border-default bg-default/40 p-2 text-[11px] text-dimmed"
      >
        <UIcon name="i-lucide-smartphone" class="mt-0.5 size-3 shrink-0 text-muted" />
        <span>{{ t('account.security.location.needsMfa') }}</span>
      </p>

      <!-- The allow-list -->
      <div class="flex flex-col gap-2">
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-medium text-highlighted">
            {{ armed ? t('account.security.location.armed') : t('account.security.location.off') }}
          </span>
          <UButton
            v-if="armed"
            :label="t('account.security.location.disarm')"
            icon="i-lucide-globe"
            color="neutral"
            variant="ghost"
            size="3xs"
            :disabled="saving"
            @click="disarm()"
          />
        </div>

        <ul v-if="armed" class="flex flex-wrap gap-1.5">
          <li
            v-for="code in allowed"
            :key="code"
            class="flex items-center gap-1 rounded-full border border-default bg-elevated/60 py-0.5 pe-1 ps-2 text-[11px] text-highlighted"
          >
            <span>{{ countryFlagEmoji(code) }} {{ countryName(code) ?? code }}</span>
            <UButton
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              :disabled="saving"
              :aria-label="t('account.security.location.remove', { country: countryName(code) ?? code })"
              @click="removeCountry(code)"
            />
          </li>
        </ul>

        <!-- Same shape as the profile's country picker: filter on the code as well
             as the name (people type "ES", not "Spain"), and virtualize — this list
             is ~200 rows. -->
        <USelectMenu
          :model-value="picking"
          :items="options"
          value-key="value"
          label-key="label"
          :filter-fields="['label', 'value']"
          :search-input="{ placeholder: t('account.security.location.searchPlaceholder'), icon: 'i-lucide-search' }"
          virtualize
          size="xs"
          class="w-full"
          :disabled="saving || atCap || !entitled || !mfa.enrolled.value"
          :placeholder="atCap
            ? t('account.security.location.atCap', { n: MAX_ALLOWED_COUNTRIES })
            : t('account.security.location.addPlaceholder')"
          @update:model-value="addCountry"
        />

        <p class="flex items-start gap-1.5 text-[11px] text-dimmed">
          <UIcon name="i-lucide-info" class="mt-0.5 size-3 shrink-0" />
          <span>{{ t('account.security.location.failOpen') }}</span>
        </p>
      </div>

      <!-- Vault step-up -->
      <div class="flex items-start justify-between gap-2 border-t border-default pt-2.5">
        <div class="min-w-0">
          <span class="text-xs text-highlighted">{{ t('account.security.stepUp.label') }}</span>
          <p class="text-[11px] text-dimmed">{{ t('account.security.stepUp.hint') }}</p>
        </div>
        <USwitch
          :model-value="stepUp"
          :disabled="saving || !entitled || !mfa.enrolled.value"
          size="sm"
          class="mt-0.5 shrink-0"
          @update:model-value="toggleStepUp"
        />
      </div>
    </div>
  </ThemesTierGate>
</template>
