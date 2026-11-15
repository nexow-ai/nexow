<script setup lang="ts">
import { PAID_PLANS, SUBSCRIPTION_PRICING, subscriptionPriceCents, type BillingInterval } from '~/billing/plans'

definePageMeta({ layout: false })
useHead({ title: 'Plans and subscriptions · Nexow', meta: [{ name: 'referrer', content: 'no-referrer' }] })
type Bridge = (request: Record<string, unknown>) => Promise<Record<string, unknown>>
const embedded = ref(false)
const loading = ref(true)
const busy = ref(false)
const error = ref('')
const account = ref<Record<string, unknown> | null>(null)
const canPurchase = ref(false)
const interval = ref<BillingInterval>('yearly')
function bridge(): Bridge | undefined {
  return (window as unknown as { nexowMobileBilling?: Bridge }).nexowMobileBilling
}
async function refresh() {
  if (!bridge()) { loading.value = false; return }
  loading.value = true
  error.value = ''
  try {
    const response = await bridge()!({ action: 'account' })
    account.value = response.account as Record<string, unknown>
    canPurchase.value = response.canPurchase === true
  } catch { error.value = 'Could not load your subscription. Please retry.' }
  finally { loading.value = false }
}
async function action(name: 'checkout' | 'portal', plan?: string) {
  if (busy.value || !canPurchase.value) return
  busy.value = true
  error.value = ''
  try { await bridge()!({ action: name, plan, yearly: interval.value === 'yearly' }) }
  catch { error.value = 'Could not open billing. Please retry or return to Nexow.' }
  finally { busy.value = false }
}
function formatPrice(plan: typeof PAID_PLANS[number]) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: 'USD' })
    .format(subscriptionPriceCents(plan, interval.value) / 100)
}
onMounted(() => {
  embedded.value = !!bridge()
  window.addEventListener('flutterInAppWebViewPlatformReady', refresh)
  window.addEventListener('nexow:billing-updated', refresh)
  refresh()
})
onBeforeUnmount(() => {
  window.removeEventListener('flutterInAppWebViewPlatformReady', refresh)
  window.removeEventListener('nexow:billing-updated', refresh)
})
</script>

<template>
  <main class="billing-page">
    <header><span class="wordmark">Nexow</span><h1>Plans and subscriptions</h1><p>Your Nexow account, across web and mobile.</p></header>
    <template v-if="!embedded && !loading">
      <p>This page is opened from the Nexow mobile app.</p>
      <NuxtLink class="primary" to="/?account=plans">Open web plans</NuxtLink>
    </template>
    <template v-else>
      <p v-if="loading" role="status">Loading your account…</p>
      <p v-if="error" role="alert" class="error">{{ error }} <button type="button" @click="refresh">Retry</button></p>
      <section v-if="account" aria-label="Current subscription" class="current">
        <strong>Current plan: {{ account.plan_key }}</strong>
        <p>{{ Number(account.available ?? 0).toLocaleString() }} available credits</p>
        <p v-if="account.cancel_at_period_end">Your subscription ends at the current billing period.</p>
        <button v-if="canPurchase && account.plan_key !== 'free'" type="button" :disabled="busy" @click="action('portal')">Manage subscription</button>
        <button type="button" :disabled="loading" @click="refresh">Refresh account</button>
      </section>
      <fieldset><legend>Billing interval</legend>
        <label><input v-model="interval" type="radio" value="monthly"> Monthly</label>
        <label><input v-model="interval" type="radio" value="yearly"> Yearly · two months free</label>
      </fieldset>
      <section class="plans" aria-label="Nexow plans">
        <article><h2>Nexow Free</h2><p>Free</p><span v-if="account?.plan_key === 'free'">Current plan</span></article>
        <article v-for="plan in PAID_PLANS" :key="plan">
          <h2>{{ SUBSCRIPTION_PRICING[plan].name }}</h2>
          <p class="price">{{ formatPrice(plan) }} <small>/ {{ interval === 'yearly' ? 'year' : 'month' }}</small></p>
          <span v-if="account?.plan_key === plan">Current plan</span>
          <button v-else-if="canPurchase" type="button" class="primary" :disabled="busy || loading" @click="action('checkout', plan)">Choose {{ SUBSCRIPTION_PRICING[plan].name }}</button>
        </article>
        <article><h2>Nexow Partner</h2><p>Custom plans for your organization.</p></article>
      </section>
      <p v-if="account && !canPurchase">Purchases and external billing links are unavailable in this distribution. Your existing subscription remains available across your devices.</p>
      <p v-if="busy" role="status">Opening secure billing…</p>
      <p class="hint">Your plan updates after the payment is confirmed by Nexow. If you closed checkout, use Refresh account to check its latest status.</p>
    </template>
  </main>
</template>

<style scoped>
.billing-page{max-width:50rem;margin:auto;padding:1.5rem;color:var(--ui-text,#1d1b26);background:var(--ui-bg,#fff);min-height:100dvh;box-sizing:border-box;font-family:system-ui,sans-serif;overflow-wrap:anywhere}
.wordmark{font-weight:750;color:#8069e8}h1{font-size:1.6rem;margin:.75rem 0}h2{font-size:1.15rem}p{line-height:1.5}.plans{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,15rem),1fr));gap:1rem}.plans article,.current{border:1px solid var(--ui-border,#ddd9e5);padding:1rem;border-radius:1rem;margin-block:1rem}.price{font-size:1.4rem;font-weight:650}.price small{font-size:.8rem;font-weight:400}fieldset{border:0;padding:0;margin:1rem 0}label{display:inline-block;margin:.5rem 1rem .5rem 0}button,.primary{display:inline-block;min-height:2.75rem;padding:.65rem .9rem;margin:.3rem .4rem .3rem 0;border:1px solid var(--ui-border,#ddd9e5);border-radius:.65rem;background:var(--ui-bg-elevated,#f3f0f9);color:inherit;cursor:pointer;font:inherit}.primary{background:#7760db;color:white;text-decoration:none}button:disabled{opacity:.5;cursor:wait}.error{color:#c83245}.hint{font-size:.85rem;opacity:.75}
@media(prefers-color-scheme:dark){.billing-page{color:var(--ui-text,#ece9f4);background:var(--ui-bg,#17151d)}}
</style>
