<script setup lang="ts">
// Live test of the working draft — "would this bot fire right now?". Candle bots
// evaluate CLIENT-SIDE: fetch fresh candles from the keyless venue and run the
// same pure processor the server would (app/bots/preview.ts), reporting whether
// the condition is currently met plus the observed metric (RSI 27.4, move -6.2%…).
// Account bots can't be probed from the browser (their credentials live only in
// the cloud), so they go through the server's dry-run route instead.
import { builderToSpec, isAccountProcessor, isWalletProcessor, type BotBuilder } from '~/bots/builder'
import { previewLimit, previewSpec, type SpecPreview } from '~/bots/preview'
import { KEYLESS_PROVIDERS } from '~/bots/keylessProviders'

const props = withDefaults(defineProps<{
  builder: BotBuilder
  /** Run once on mount (the deploy dialog); otherwise wait for run(). */
  auto?: boolean
}>(), { auto: false })

const { t } = useI18n({ useScope: 'global' })
const store = useBots()

const testing = ref(false)
const ran = ref(false)
const preview = ref<SpecPreview | null>(null)
const serverResult = ref<{ status: string; signals: number; error: string | null } | null>(null)

async function run() {
  if (testing.value) return
  testing.value = true
  preview.value = null
  serverResult.value = null
  try {
    const spec = builderToSpec(props.builder)
    // Account AND wallet bots test via a server dry-run (the server holds the
    // account credential; wallet snapshots are keyless but share the same path).
    if (isAccountProcessor(props.builder.processor) || isWalletProcessor(props.builder.processor)) {
      const res = await store.dryRun(spec)
      serverResult.value = { status: res.status, signals: res.signals.length, error: res.error }
    } else {
      const provider = KEYLESS_PROVIDERS[spec.source.provider]
      if (!provider) throw new Error(t('bots.preview.badProvider'))
      const candles = await provider.fetchHistory(
        { symbol: spec.source.symbol ?? '', interval: spec.source.interval, limit: previewLimit(spec) },
        null
      )
      preview.value = previewSpec(spec, candles, Date.now())
    }
  } catch (e) {
    preview.value = {
      status: 'error',
      error: e instanceof Error ? e.message : 'test failed',
      matched: null,
      metrics: [],
      lastClose: null,
      candleCount: 0
    }
  } finally {
    testing.value = false
    ran.value = true
  }
}

onMounted(() => { if (props.auto) void run() })
defineExpose({ run })

const headline = computed(() => {
  if (serverResult.value) {
    const r = serverResult.value
    if (r.error) return { tone: 'error' as const, icon: 'i-lucide-triangle-alert', text: r.error }
    if (r.status === 'error') return { tone: 'error' as const, icon: 'i-lucide-triangle-alert', text: t('bots.preview.serverError') }
    return {
      tone: 'ok' as const,
      icon: 'i-lucide-circle-check',
      text: r.signals > 0 ? t('bots.preview.serverFired', { n: r.signals }) : t('bots.preview.serverOk')
    }
  }
  const p = preview.value
  if (!p) return null
  if (p.status === 'error') return { tone: 'error' as const, icon: 'i-lucide-triangle-alert', text: p.error ?? '' }
  if (p.matched === true) return { tone: 'hot' as const, icon: 'i-lucide-bell-ring', text: t('bots.preview.matched') }
  if (p.matched === false) return { tone: 'ok' as const, icon: 'i-lucide-circle-check', text: t('bots.preview.notMatched') }
  return { tone: 'ok' as const, icon: 'i-lucide-circle-check', text: t('bots.preview.feedOk') }
})
</script>

<template>
  <div class="flex flex-col gap-1.5" data-bots-preview>
    <UButton
      v-if="!auto"
      :label="testing ? t('bots.preview.testing') : t('bots.preview.test')"
      icon="i-lucide-flask-conical"
      color="neutral"
      variant="ghost"
      size="xs"
      class="self-start"
      :loading="testing"
      @click="run"
    />
    <div v-else-if="testing" class="flex items-center gap-1.5 text-[11px] text-muted">
      <UIcon name="i-lucide-loader-circle" class="size-3.5 animate-spin" />
      {{ t('bots.preview.testing') }}
    </div>

    <div
      v-if="ran && !testing && headline"
      class="flex flex-col gap-1 rounded-lg border px-2.5 py-2"
      :class="headline.tone === 'error' ? 'border-error/40 bg-error/5' : headline.tone === 'hot' ? 'border-warning/40 bg-warning/5' : 'border-success/30 bg-success/5'"
    >
      <p
        class="flex items-start gap-1.5 text-[12px] leading-snug"
        :class="headline.tone === 'error' ? 'text-error' : headline.tone === 'hot' ? 'text-warning' : 'text-success'"
      >
        <UIcon :name="headline.icon" class="mt-0.5 size-3.5 shrink-0" />
        <span class="min-w-0">{{ headline.text }}</span>
      </p>
      <div v-if="preview && preview.status === 'ok'" class="flex flex-wrap gap-x-3 gap-y-0.5 pl-5 text-[11px] text-muted">
        <span v-if="preview.lastClose != null">
          {{ t('bots.preview.metric.lastClose') }} <span class="font-mono text-highlighted">{{ preview.lastClose.toLocaleString('en-US', { maximumFractionDigits: 2 }) }}</span>
        </span>
        <span v-for="m in preview.metrics" :key="m.key">
          {{ t('bots.preview.metric.' + m.key) }} <span class="font-mono text-highlighted">{{ m.value }}</span>
        </span>
      </div>
    </div>
  </div>
</template>
