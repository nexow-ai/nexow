<script setup lang="ts">
// Once-per-account celebration after the onboarding tour: the auth-wall pitched
// SIGNUP_BONUS_CREDITS, the SQL trigger granted them, and this modal makes that
// landing feel real. Mounted app-wide; useSignupBonus.offer() opens it.

import { formatTokens } from '~/codegen/usage'
import { useCredits } from '~/composables/account/useCredits'
import { useSignupBonus } from '~/composables/account/useSignupBonus'

const { t, locale } = useI18n({ useScope: 'global' })
const credits = useCredits()
const { open, amount, acknowledge } = useSignupBonus()

const amountLabel = computed(() => amount.toLocaleString(locale.value))

// Refresh the chip as soon as the modal opens so the balance line is live, not
// a stale 0 from before the signup trigger landed.
watch(open, (isOpen) => {
  if (isOpen) void credits.load()
})

function close() {
  acknowledge()
}
</script>

<template>
  <UiModal :open="open" :ui="{ content: 'max-w-sm' }" @update:open="(v: boolean) => { if (!v) close() }">
    <template #body>
      <div class="celebrate flex flex-col items-center gap-3 py-5 text-center">
        <span class="burst-wrap">
          <AccountSignupBonusBurstSvg class="size-28" />
        </span>
        <h3 class="text-lg font-bold text-highlighted">
          {{ t('account.signupBonus.title') }}
        </h3>
        <p class="max-w-[17rem] text-xs leading-relaxed text-muted">
          {{ t('account.signupBonus.body') }}
        </p>
        <div class="flex flex-col items-center gap-1">
          <div class="balance-pill rounded-full px-3 py-1 text-sm font-semibold">
            {{ t('account.signupBonus.amount', { n: amountLabel }) }}
          </div>
          <p v-if="credits.loaded.value" class="text-[11px] text-dimmed">
            {{ t('account.billing.creditsNewBalance', { n: formatTokens(credits.available.value) }) }}
          </p>
        </div>
        <UButton
          :label="t('account.signupBonus.cta')"
          color="primary"
          block
          class="mt-1"
          @click="close"
        />
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.celebrate {
  --a: #34d399;
}

.burst-wrap {
  display: grid;
  place-items: center;
  filter: drop-shadow(0 10px 28px color-mix(in oklch, var(--a) 40%, transparent));
}

.balance-pill {
  color: var(--a);
  background: color-mix(in oklch, var(--a) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 26%, transparent);
  animation: rise 0.45s ease both;
  animation-delay: 0.18s;
}

.celebrate h3,
.celebrate p {
  animation: rise 0.45s ease both;
}

.celebrate h3 { animation-delay: 0.08s; }
.celebrate p { animation-delay: 0.14s; }

@keyframes rise {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}

@media (prefers-reduced-motion: reduce) {
  .celebrate h3,
  .celebrate p,
  .balance-pill { animation: none; }
}
</style>
