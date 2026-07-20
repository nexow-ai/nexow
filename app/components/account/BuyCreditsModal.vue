<script setup lang="ts">
// Buy AI credits — a one-time top-up. Lists the CREDIT_PACKS as accent tiles (volume
// discount up the tiers, one "Best value" featured), and on pick starts a Stripe
// Checkout (mode:'payment') and redirects to it. The credit grant + billing-history
// row land on the webhook when payment completes; on return the app shows a success
// toast and refreshes the balance (see useBillingReturn).
import { CREDIT_PACKS, packCredits, packDiscount, type CreditPack } from '~/billing/plans'
import { useCreditMargin } from '~/composables/account/useCreditMargin'
import { notify } from '~/utils/notify'

const props = defineProps<{ open: boolean }>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()

const { t, locale } = useI18n({ useScope: 'global' })
const margin = useCreditMargin()

// Which pack's checkout is redirecting (disables the whole list).
const busy = ref<string | null>(null)

/** Credits this pack grants at the deployment's margin (matches what checkout charges). */
function packCr(pack: CreditPack): number {
  return packCredits(pack, margin)
}
function usd(cents: number): string {
  return (cents / 100).toLocaleString(locale.value, { style: 'currency', currency: 'USD' })
}
/** Effective price per 1,000 credits, for the tiny rate line. */
function perK(pack: CreditPack): string {
  const per1k = pack.priceCents / 100 / (packCr(pack) / 1000)
  return per1k.toLocaleString(locale.value, { style: 'currency', currency: 'USD', maximumFractionDigits: 3 })
}
function creditsLabel(n: number): string {
  return n.toLocaleString(locale.value)
}
function discountPct(pack: CreditPack): number {
  return Math.round(packDiscount(pack) * 100)
}

async function buy(pack: CreditPack): Promise<void> {
  if (busy.value) return
  busy.value = pack.id
  try {
    const { url } = await $fetch<{ url: string | null }>('/api/billing/checkout-credits', {
      method: 'POST',
      body: { packId: pack.id }
    })
    if (url && import.meta.client) {
      window.location.href = url
      return
    }
    throw new Error('no checkout url')
  } catch (err) {
    const status = (err as { statusCode?: number })?.statusCode
    notify({
      level: status === 503 ? 'info' : 'error',
      title: t('account.credits.buyTitle'),
      description: t('account.credits.checkoutError')
    })
  } finally {
    busy.value = null
  }
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('account.credits.buyTitle')"
    :description="t('account.credits.buySubtitle')"
    :ui="{ content: 'max-w-md' }"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <button
          v-for="pack in CREDIT_PACKS"
          :key="pack.id"
          type="button"
          class="pack relative flex items-center gap-3 rounded-xl border p-3 text-left transition"
          :class="{ 'pack--featured': pack.featured }"
          :disabled="!!busy"
          @click="buy(pack)"
        >
          <span class="pack-ico flex size-9 shrink-0 items-center justify-center rounded-lg">
            <UIcon name="i-lucide-coins" class="size-4" />
          </span>
          <div class="min-w-0 flex-1">
            <div class="flex items-center gap-1.5">
              <span class="text-sm font-bold text-highlighted">{{ creditsLabel(packCr(pack)) }}</span>
              <span class="text-[11px] text-muted">{{ t('account.credits.credits') }}</span>
              <span v-if="pack.featured" class="best-badge">{{ t('account.credits.bestValue') }}</span>
              <span v-else-if="discountPct(pack) > 0" class="off-badge">
                {{ t('account.credits.off', { pct: discountPct(pack) }) }}
              </span>
            </div>
            <div class="mt-0.5 text-[10px] text-dimmed">{{ perK(pack) }} / 1K</div>
          </div>
          <div class="flex shrink-0 items-center gap-2">
            <span class="text-sm font-semibold text-highlighted">{{ usd(pack.priceCents) }}</span>
            <UIcon
              :name="busy === pack.id ? 'i-lucide-loader-circle' : 'i-lucide-arrow-right'"
              class="size-4 text-muted"
              :class="{ 'animate-spin': busy === pack.id }"
            />
          </div>
        </button>
        <p class="px-1 pt-1 text-[10px] leading-relaxed text-dimmed">{{ t('account.credits.buyFootnote') }}</p>
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.pack {
  border-color: color-mix(in oklch, var(--ui-border) 88%, transparent);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}
.pack:hover:not(:disabled) {
  border-color: color-mix(in oklch, var(--ui-primary) 45%, transparent);
  box-shadow: 0 12px 26px -18px color-mix(in oklch, var(--ui-primary) 70%, transparent);
  transform: translateY(-1px);
}
.pack:disabled { opacity: 0.6; cursor: default; }
.pack--featured {
  border-color: color-mix(in oklch, var(--ui-primary) 50%, transparent);
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--ui-primary) 10%, transparent), transparent 60%),
    color-mix(in oklch, var(--ui-bg-elevated) 70%, transparent);
}
.pack-ico {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 14%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 26%, transparent);
}
.best-badge, .off-badge {
  display: inline-flex;
  align-items: center;
  padding: 1px 7px;
  border-radius: 999px;
  font-size: 9px;
  font-weight: 700;
  letter-spacing: .03em;
  text-transform: uppercase;
}
.best-badge {
  color: white;
  background: linear-gradient(135deg, color-mix(in oklch, var(--ui-primary) 85%, white), var(--ui-primary));
}
.off-badge {
  color: #059669;
  background: color-mix(in oklch, #16c79a 14%, transparent);
  border: 1px solid color-mix(in oklch, #16c79a 26%, transparent);
}
</style>
