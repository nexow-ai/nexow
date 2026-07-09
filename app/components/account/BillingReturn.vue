<script setup lang="ts">
// Post-checkout return handler + celebratory confirmation. Stripe redirects back to
// /?billing=<result> (success = subscription, credits = one-time top-up, cancelled,
// portal). This reads that once on the client, refreshes the balance, then either shows
// an animated confirmation modal or a toast — and strips the query param so a page
// reload doesn't replay the celebration. Mounted once, app-wide.
import { useCredits } from '~/composables/account/useCredits'
import { PLANS } from './plans'
import { formatTokens } from '~/codegen/usage'
import { notify } from '~/utils/notify'

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const credits = useCredits()

const open = ref(false)
const kind = ref<'plan' | 'credits'>('plan')

const planMeta = computed(() => PLANS.find((p) => p.key === credits.plan.value) ?? PLANS[0]!)

onMounted(async () => {
  const raw = route.query.billing
  const val = Array.isArray(raw) ? raw[0] : raw
  if (!val) return

  // Strip the param first so a reload can't replay it.
  const query = { ...route.query }
  delete query.billing
  void router.replace({ query })

  if (val === 'cancelled') {
    notify({ level: 'info', title: t('account.billing.cancelledTitle'), description: t('account.billing.cancelledBody') })
    return
  }

  // success / credits / portal all reflect a balance change — refresh, then celebrate
  // (portal edits are silent; there's nothing to celebrate).
  await credits.load()
  if (val === 'portal') return
  kind.value = val === 'credits' ? 'credits' : 'plan'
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
        <div class="balance-pill rounded-full px-3 py-1 text-sm font-semibold">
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
