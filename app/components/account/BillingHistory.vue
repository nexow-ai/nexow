<script setup lang="ts">
// Account → Plans → Billing: the user's payment history (subscription invoices +
// one-time credit purchases), read from /api/billing/transactions (RLS-scoped). Each
// row shows what was bought, the credits it granted, the amount, the date, and a link
// to the Stripe invoice/receipt when available.
const { t, locale } = useI18n({ useScope: 'global' })

interface Transaction {
  id: string
  kind: 'subscription' | 'purchase' | 'refund' | 'adjustment'
  status: string
  amount_cents: number
  currency: string
  credits: number
  description: string | null
  plan_key: string | null
  invoice_url: string | null
  created_at: string
}

const transactions = ref<Transaction[]>([])
const loaded = ref(false)

onMounted(async () => {
  try {
    const data = await $fetch<{ transactions: Transaction[] }>('/api/billing/transactions')
    transactions.value = data.transactions ?? []
  } catch {
    // 401 / billing off → stay empty.
  } finally {
    loaded.value = true
  }
})

const KIND_ICON: Record<Transaction['kind'], string> = {
  subscription: 'i-lucide-refresh-cw',
  purchase: 'i-lucide-coins',
  refund: 'i-lucide-undo-2',
  adjustment: 'i-lucide-sliders-horizontal'
}

function money(cents: number, currency: string): string {
  return (cents / 100).toLocaleString(locale.value, { style: 'currency', currency: (currency || 'usd').toUpperCase() })
}
function when(iso: string): string {
  return new Date(iso).toLocaleDateString(locale.value, { year: 'numeric', month: 'short', day: 'numeric' })
}
function kindLabel(kind: Transaction['kind']): string {
  return t(`account.billing.kind.${kind}`)
}
</script>

<template>
  <div class="flex flex-col gap-2 p-1">
    <p v-if="loaded && !transactions.length" class="rounded-xl border border-default p-4 text-center text-xs text-dimmed">
      {{ t('account.billing.empty') }}
    </p>

    <div
      v-for="tx in transactions"
      :key="tx.id"
      class="tx flex items-center gap-2.5 rounded-xl border p-2.5"
    >
      <span class="tx-ico flex size-8 shrink-0 items-center justify-center rounded-lg">
        <UIcon :name="KIND_ICON[tx.kind]" class="size-4" />
      </span>
      <div class="min-w-0 flex-1">
        <div class="flex items-center gap-1.5">
          <span class="truncate text-xs font-semibold text-highlighted">
            {{ tx.description || kindLabel(tx.kind) }}
          </span>
          <span v-if="tx.credits > 0" class="credits-chip shrink-0 rounded-full px-1.5 py-0.5 text-[9px] font-bold">
            +{{ tx.credits.toLocaleString(locale) }}
          </span>
        </div>
        <div class="mt-0.5 text-[10px] text-dimmed">
          {{ kindLabel(tx.kind) }} · {{ when(tx.created_at) }}
        </div>
      </div>
      <div class="flex shrink-0 flex-col items-end gap-0.5">
        <span class="text-xs font-semibold text-highlighted">{{ money(tx.amount_cents, tx.currency) }}</span>
        <a
          v-if="tx.invoice_url"
          :href="tx.invoice_url"
          target="_blank"
          rel="noopener"
          class="inline-flex items-center gap-0.5 text-[10px] text-primary hover:underline"
        >
          {{ t('account.billing.invoice') }}
          <UIcon name="i-lucide-external-link" class="size-2.5" />
        </a>
      </div>
    </div>
  </div>
</template>

<style scoped>
.tx {
  border-color: color-mix(in oklch, var(--ui-border) 88%, transparent);
  background: color-mix(in oklch, var(--ui-bg-elevated) 55%, transparent);
}
.tx-ico {
  color: var(--ui-primary);
  background: color-mix(in oklch, var(--ui-primary) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--ui-primary) 24%, transparent);
}
.credits-chip {
  color: #059669;
  background: color-mix(in oklch, #16c79a 14%, transparent);
  border: 1px solid color-mix(in oklch, #16c79a 26%, transparent);
}
</style>
