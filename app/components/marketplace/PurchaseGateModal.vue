<script setup lang="ts">
// The moment before money moves.
//
// CheckoutModal is the payment machine. This dialog is the warning that comes
// first: plain words about Phantom, USDC, signing to the creator, and that
// settled transfers are final — with enough motion that the screen feels like a
// decision, not a terms dump.
import { formatUsdc } from '~/marketplace/usdc'
import { ASSET_ICONS, type AssetKind } from '~/marketplace/assetTypes'

const props = defineProps<{
  open: boolean
  kind: AssetKind
  title: string
  seller: string
  priceUsdc: number
  /** What the viewer was trying to do — colours the copy, not the payment. */
  intent?: 'library' | 'canvas' | null
}>()

const emit = defineEmits<{
  'update:open': [value: boolean]
  continue: []
}>()

const { t } = useI18n({ useScope: 'global' })

const STEPS = [
  { key: 'connect', icon: 'i-lucide-wallet' },
  { key: 'pay', icon: 'i-lucide-coins' },
  { key: 'sign', icon: 'i-lucide-pen-line' },
  { key: 'unlock', icon: 'i-lucide-unlock' }
] as const

const intentLine = computed(() => {
  if (props.intent === 'library') return t('marketplace.purchaseGate.intentSave')
  if (props.intent === 'canvas') return t('marketplace.purchaseGate.intentFork')
  return ''
})

function close() {
  emit('update:open', false)
}

function continuePay() {
  emit('continue')
}
</script>

<template>
  <UiModal
    :open="props.open"
    :title="t('marketplace.purchaseGate.title')"
    :description="t('marketplace.purchaseGate.subtitle', { title: props.title || t(`marketplace.kinds.${props.kind}`) })"
    @update:open="(v: boolean) => emit('update:open', v)"
  >
    <template #body>
      <div class="purchase-gate flex flex-col gap-4">
        <!-- Hero: price + creator, with a soft orbit behind the lock. -->
        <div class="relative overflow-hidden rounded-xl border border-primary/25 bg-gradient-to-br from-primary/10 via-elevated/40 to-default p-4">
          <div class="purchase-gate__orbit" aria-hidden="true" />
          <div class="purchase-gate__orbit purchase-gate__orbit--slow" aria-hidden="true" />

          <div class="relative flex items-center gap-3">
            <div class="purchase-gate__lock relative flex size-14 shrink-0 items-center justify-center">
              <span class="purchase-gate__glow absolute inset-0 rounded-full bg-primary/20" />
              <span class="relative flex size-12 items-center justify-center rounded-full bg-default/90 ring-1 ring-primary/30 shadow-sm">
                <UIcon name="i-lucide-lock" class="size-5 text-primary" />
              </span>
              <span class="purchase-gate__coin absolute -end-1 -top-1 flex size-6 items-center justify-center rounded-full bg-primary text-[10px] font-bold text-inverted shadow">
                $
              </span>
            </div>

            <div class="min-w-0 flex-1">
              <div class="flex min-w-0 items-center gap-1.5">
                <UIcon :name="ASSET_ICONS[props.kind]" class="size-3.5 shrink-0 text-muted" />
                <p class="truncate text-[14px] font-semibold text-highlighted">{{ props.title }}</p>
              </div>
              <p v-if="props.seller" class="truncate text-[11px] text-muted">
                {{ t('marketplace.purchaseGate.by', { name: props.seller }) }}
              </p>
              <p class="mt-1.5 flex items-center gap-1.5 text-lg font-semibold tabular-nums text-primary">
                <UiSolanaMark :size="15" />
                {{ formatUsdc(props.priceUsdc) }}
              </p>
            </div>
          </div>

          <p v-if="intentLine" class="relative mt-3 text-[11px] leading-4 text-muted">
            {{ intentLine }}
          </p>
        </div>

        <!-- Staggered steps: connect → pay → sign → unlock. -->
        <div>
          <p class="mb-2 text-[11px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('marketplace.purchaseGate.stepsTitle') }}
          </p>
          <ol class="flex flex-col gap-2">
            <li
              v-for="(step, i) in STEPS"
              :key="step.key"
              class="purchase-gate__step flex items-start gap-2.5 rounded-lg border border-default bg-elevated/30 p-2.5"
              :style="{ animationDelay: `${80 + i * 90}ms` }"
            >
              <span
                class="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary"
              >
                <UIcon :name="step.icon" class="size-3.5" />
              </span>
              <div class="min-w-0 flex-1">
                <p class="text-[12px] font-medium text-highlighted">
                  {{ step.key === 'pay'
                    ? t('marketplace.purchaseGate.steps.pay.title', { price: formatUsdc(props.priceUsdc) })
                    : t(`marketplace.purchaseGate.steps.${step.key}.title`) }}
                </p>
                <p class="text-[11px] leading-4 text-muted">
                  {{ t(`marketplace.purchaseGate.steps.${step.key}.body`) }}
                </p>
              </div>
              <span class="mt-1 text-[10px] font-semibold tabular-nums text-dimmed">{{ i + 1 }}</span>
            </li>
          </ol>
        </div>

        <!-- Finality warning. -->
        <div class="purchase-gate__warn flex items-start gap-2.5 rounded-lg border border-warning/40 bg-warning/10 p-2.5">
          <UIcon name="i-lucide-shield-alert" class="mt-0.5 size-4 shrink-0 text-warning" />
          <div class="min-w-0">
            <p class="text-[12px] font-medium text-warning">
              {{ t('marketplace.purchaseGate.warningTitle') }}
            </p>
            <p class="text-[11px] leading-4 text-warning/90">
              {{ t('marketplace.purchaseGate.warningBody') }}
            </p>
          </div>
        </div>
      </div>
    </template>

    <template #footer>
      <div class="flex w-full items-center justify-end gap-2">
        <UButton
          :label="t('marketplace.purchaseGate.cancel')"
          color="neutral"
          variant="soft"
          @click="close"
        />
        <UButton
          :label="t('marketplace.purchaseGate.continue')"
          icon="i-lucide-wallet"
          color="primary"
          class="purchase-gate__cta"
          @click="continuePay"
        />
      </div>
    </template>
  </UiModal>
</template>

<style scoped>
.purchase-gate__orbit {
  position: absolute;
  inset: -40% -20%;
  border-radius: 50%;
  background: radial-gradient(circle at 30% 40%, color-mix(in oklch, var(--ui-primary) 18%, transparent), transparent 55%);
  animation: purchase-gate-drift 8s ease-in-out infinite;
  pointer-events: none;
}
.purchase-gate__orbit--slow {
  inset: -20% -40%;
  background: radial-gradient(circle at 70% 60%, color-mix(in oklch, var(--ui-primary) 12%, transparent), transparent 50%);
  animation-duration: 12s;
  animation-direction: reverse;
}

.purchase-gate__glow {
  animation: purchase-gate-pulse 2.4s ease-in-out infinite;
}
.purchase-gate__coin {
  animation: purchase-gate-coin 2.8s ease-in-out infinite;
}

.purchase-gate__step {
  opacity: 0;
  transform: translateY(8px);
  animation: purchase-gate-rise 0.45s ease-out forwards;
}

.purchase-gate__warn {
  animation: purchase-gate-rise 0.45s ease-out 0.45s both;
}

.purchase-gate__cta {
  animation: purchase-gate-cta 2.2s ease-in-out infinite;
}

@keyframes purchase-gate-drift {
  0%, 100% { transform: translate(0, 0) scale(1); }
  50% { transform: translate(4%, -3%) scale(1.05); }
}

@keyframes purchase-gate-pulse {
  0%, 100% { opacity: 0.45; transform: scale(0.92); }
  50% { opacity: 0.9; transform: scale(1.08); }
}

@keyframes purchase-gate-coin {
  0%, 100% { transform: translateY(0) rotate(-6deg); }
  50% { transform: translateY(-3px) rotate(8deg); }
}

@keyframes purchase-gate-rise {
  from { opacity: 0; transform: translateY(8px); }
  to { opacity: 1; transform: translateY(0); }
}

@keyframes purchase-gate-cta {
  0%, 100% { box-shadow: 0 0 0 0 color-mix(in oklch, var(--ui-primary) 0%, transparent); }
  50% { box-shadow: 0 0 0 4px color-mix(in oklch, var(--ui-primary) 18%, transparent); }
}

@media (prefers-reduced-motion: reduce) {
  .purchase-gate__orbit,
  .purchase-gate__glow,
  .purchase-gate__coin,
  .purchase-gate__cta {
    animation: none;
  }
  .purchase-gate__step,
  .purchase-gate__warn {
    animation: none;
    opacity: 1;
    transform: none;
  }
}
</style>
