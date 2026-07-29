<script setup lang="ts">
// Post-checkout return handler + celebratory confirmation. Stripe redirects back to
// /?billing=<result> (success = subscription, credits = one-time top-up, cancelled,
// portal). For credit purchases we verify the Checkout session server-side (so credits
// land even if the webhook is delayed) and show the pack amount added — not the user's
// total balance, which was misleading when they already had credits. Mounted once, app-wide.
import { useCredits } from '~/composables/account/useCredits'
import { buildPlans } from './plans'
import { creditPack, packCredits } from '~/billing/plans'
import { useCreditMargin } from '~/composables/account/useCreditMargin'
import { formatTokens } from '~/codegen/usage'
import { notify } from '~/utils/notify'

const { t, locale } = useI18n({ useScope: 'global' })
const route = useRoute()
const router = useRouter()
const credits = useCredits()
const margin = useCreditMargin()
const history = useNoticeHistory()
const plans = computed(() => buildPlans(margin))

const open = ref(false)
const kind = ref<'plan' | 'credits'>('plan')
const creditsAdded = ref(0)
const fulfilling = ref(false)

const planMeta = computed(() => plans.value.find((p) => p.key === credits.plan.value) ?? plans.value[0]!)

const creditsAddedLabel = computed(() =>
  creditsAdded.value.toLocaleString(locale.value)
)

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fulfillCreditPurchase(sessionId: string): Promise<number> {
  const deadline = Date.now() + 20_000
  while (Date.now() < deadline) {
    const res = await $fetch<{
      status: 'pending' | 'fulfilled'
      granted: number
    }>('/api/billing/fulfill-credits', { method: 'POST', body: { sessionId } })
    if (res.status === 'fulfilled' && res.granted > 0) return res.granted
    if (res.status === 'pending') {
      await sleep(1200)
      continue
    }
    break
  }
  return 0
}

async function reconcileMissedPurchases(): Promise<number> {
  try {
    const res = await $fetch<{ fulfilled: { sessionId: string; granted: number }[] }>(
      '/api/billing/reconcile-credits',
      { method: 'POST' }
    )
    return res.fulfilled.reduce((sum, row) => sum + row.granted, 0)
  } catch {
    return 0
  }
}

onMounted(async () => {
  const raw = route.query.billing
  const val = Array.isArray(raw) ? raw[0] : raw
  if (!val) return

  const sessionRaw = route.query.session_id
  const sessionId = (Array.isArray(sessionRaw) ? sessionRaw[0] : sessionRaw)?.trim() || ''
  const packRaw = route.query.pack
  const packId = (Array.isArray(packRaw) ? packRaw[0] : packRaw)?.trim() || ''
  const pack = creditPack(packId)
  const packAmount = pack ? packCredits(pack, margin) : 0

  // Strip billing params first so a reload can't replay the celebration.
  const query = { ...route.query }
  delete query.billing
  delete query.session_id
  delete query.pack
  void router.replace({ query })

  if (val === 'cancelled') {
    notify({ level: 'info', source: 'billing', title: t('account.billing.cancelledTitle'), description: t('account.billing.cancelledBody') })
    return
  }

  if (val === 'credits') {
    kind.value = 'credits'
    fulfilling.value = true
    try {
      if (sessionId) {
        creditsAdded.value = await fulfillCreditPurchase(sessionId)
      }
      if (!creditsAdded.value) {
        creditsAdded.value = await reconcileMissedPurchases()
      }
      if (!creditsAdded.value && packAmount > 0) {
        creditsAdded.value = packAmount
      }
      await credits.load()
      if (!creditsAdded.value) {
        notify({
          level: 'info',
          source: 'billing',
          title: t('account.billing.creditsPendingTitle'),
          description: t('account.billing.creditsPendingBody')
        })
        return
      }
      // The celebration is a modal, so nothing would reach the notice history on the
      // happy path — record the top-up ourselves (same reason badge unlocks do).
      history.record({
        level: 'success',
        kind: 'system',
        source: 'billing',
        title: t('account.billing.creditsAddedTitle'),
        description: t('account.billing.creditsAddedBody'),
        meta: { credits: creditsAdded.value }
      })
      open.value = true
    } catch {
      await credits.load()
      notify({
        level: 'error',
        source: 'billing',
        title: t('account.billing.creditsAddedTitle'),
        description: t('account.credits.checkoutError')
      })
    } finally {
      fulfilling.value = false
    }
    return
  }

  // success / portal — subscription balance change; refresh, then celebrate portal is silent.
  await credits.load()
  if (val === 'portal') return
  kind.value = 'plan'
  history.record({
    level: 'success',
    kind: 'system',
    source: 'billing',
    title: t('account.billing.upgradedTitle', { plan: t(`account.plans.items.${planMeta.value.key}.name`) }),
    description: t('account.billing.upgradedBody'),
    meta: { plan: planMeta.value.key }
  })
  open.value = true
})
</script>

<template>
  <UiModal :open="open" :ui="{ content: 'max-w-sm' }" @update:open="open = $event">
    <template #body>
      <div class="celebrate flex flex-col items-center gap-3 py-5 text-center" :style="{ '--a': planMeta.accent }">
        <span class="burst flex size-16 items-center justify-center rounded-2xl">
          <span class="ring" />
          <UIcon :name="kind === 'credits' ? 'i-lucide-coins' : planMeta.icon" class="relative size-8" />
        </span>
        <h3 class="text-lg font-bold text-highlighted">
          {{ kind === 'credits'
            ? t('account.billing.creditsAddedTitle')
            : t('account.billing.upgradedTitle', { plan: t(`account.plans.items.${planMeta.key}.name`) }) }}
        </h3>
        <p class="max-w-[16rem] text-xs leading-relaxed text-muted">
          {{ kind === 'credits' ? t('account.billing.creditsAddedBody') : t('account.billing.upgradedBody') }}
        </p>
        <div v-if="kind === 'credits'" class="flex flex-col items-center gap-1">
          <div class="balance-pill rounded-full px-3 py-1 text-sm font-semibold">
            {{ t('account.billing.creditsAddedAmount', { n: creditsAddedLabel }) }}
          </div>
          <p class="text-[11px] text-dimmed">
            {{ t('account.billing.creditsNewBalance', { n: formatTokens(credits.available.value) }) }}
          </p>
        </div>
        <div v-else class="balance-pill rounded-full px-3 py-1 text-sm font-semibold">
          {{ formatTokens(credits.available.value) }} {{ t('account.usage.creditsTitle') }}
        </div>
        <UButton :label="t('account.billing.done')" color="primary" block class="mt-1" @click="open = false" />
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.burst {
  position: relative;
  color: var(--a);
  background:
    radial-gradient(circle at 50% 40%, color-mix(in oklch, var(--a) 22%, transparent), transparent 70%),
    color-mix(in oklch, var(--a) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 34%, transparent);
  animation: pop .5s cubic-bezier(.2, 1.4, .4, 1) both;
}
.ring {
  position: absolute;
  inset: -6px;
  border-radius: 1.1rem;
  border: 2px solid color-mix(in oklch, var(--a) 45%, transparent);
  animation: halo 1.1s ease-out both;
}
.balance-pill {
  color: var(--a);
  background: color-mix(in oklch, var(--a) 12%, transparent);
  border: 1px solid color-mix(in oklch, var(--a) 26%, transparent);
}
.celebrate h3, .celebrate p, .balance-pill { animation: rise .45s ease both; }
.celebrate h3 { animation-delay: .08s; }
.celebrate p { animation-delay: .14s; }
.balance-pill { animation-delay: .2s; }

@keyframes pop {
  from { opacity: 0; transform: scale(.4) rotate(-12deg); }
  to { opacity: 1; transform: none; }
}
@keyframes halo {
  from { opacity: .9; transform: scale(.7); }
  to { opacity: 0; transform: scale(1.5); }
}
@keyframes rise {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: none; }
}
@media (prefers-reduced-motion: reduce) {
  .burst, .ring, .celebrate h3, .celebrate p, .balance-pill { animation: none; }
  .ring { display: none; }
}
</style>
