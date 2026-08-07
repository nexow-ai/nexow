<script setup lang="ts">
// "Test it" — fire an event through this Link and say what came out the other side.
//
// Until this existed a Link was write-only: you described the wiring, paid for the
// codegen, and then had to leave the editor and poke the real widgets to find out
// whether anything happened. When nothing did, there was no way to tell WHICH part was
// wrong — the widget not emitting, the link not mapping, or the other widget not
// listening. The Logs tab captured the link's console but not whether it forwarded.
//
// The event goes into the Link's own runtime iframe (useWidgetBus.simulateForLink), so
// this exercises the real generated connect(ctx) — not a simulation of it — and the
// verdict below distinguishes the three ways it can come up empty.
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { useWidgetBus, type LinkDelivery } from '~/composables/links/useWidgetBus'
import type { Link } from '~/widgets/db/linkDb'

const props = defineProps<{
  link: Link
  /** The widget whose editor this is — "from this widget" means from this side. */
  widgetId: string
  /** Display name of the OTHER endpoint. */
  otherTitle: string
}>()

const { t } = useI18n({ useScope: 'global' })
const bus = useWidgetBus()

const topic = ref('symbol')
const value = ref('AAPL')
/** Which endpoint is pretending to emit. Only offered on a two-way link — a one-way
 *  link forwards in one direction, so the other choice would always report nothing. */
const fromThisSide = ref(true)

type Verdict = 'idle' | 'sending' | 'notRunning' | 'noForward' | 'delivered' | 'deliveredOffscreen'
const verdict = ref<Verdict>('idle')
const deliveredTopic = ref('')

/** This widget is A when the link was created from here. */
const thisSide = computed<'A' | 'B'>(() => (props.link.sourceWidgetId === props.widgetId ? 'A' : 'B'))
const otherSide = computed<'A' | 'B'>(() => (thisSide.value === 'A' ? 'B' : 'A'))
const from = computed<'A' | 'B'>(() => (fromThisSide.value ? thisSide.value : otherSide.value))

const canSend = computed(() => !!topic.value.trim() && verdict.value !== 'sending')

// Record deliveries for THIS link only while the bar is on screen — the recorder is a
// reactive write, and a link forwarding a price stream must not pay for it.
watch(() => props.link.id, (id) => {
  bus.watchLinkDeliveries(id)
  verdict.value = 'idle'
}, { immediate: true })
onBeforeUnmount(() => bus.watchLinkDeliveries(null))

/** A number/bool/JSON literal is sent as that value; anything else as a plain string —
 *  the common case ("AAPL") shouldn't need quoting. */
function parseValue(raw: string): unknown {
  const text = raw.trim()
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

/** The link code runs in an iframe, so the round trip is a postMessage each way. */
const SETTLE_MS = 700

async function send() {
  if (!canSend.value) return
  verdict.value = 'sending'
  // Re-arming the recorder is also how it's cleared, so a verdict is never read off the
  // previous run's delivery.
  bus.watchLinkDeliveries(props.link.id)
  const sentTopic = topic.value.trim()
  const running = bus.simulateForLink(props.link.id, from.value, sentTopic, parseValue(value.value))
  if (!running) {
    verdict.value = 'notRunning'
    return
  }
  await new Promise((r) => setTimeout(r, SETTLE_MS))
  const out: LinkDelivery | null = bus.lastDelivery.value
  if (!out) {
    verdict.value = 'noForward'
    return
  }
  deliveredTopic.value = out.topic
  verdict.value = out.received ? 'delivered' : 'deliveredOffscreen'
}

const VERDICT_TONE: Record<Verdict, string> = {
  idle: '',
  sending: 'text-dimmed',
  notRunning: 'text-warning',
  noForward: 'text-warning',
  delivered: 'text-primary',
  deliveredOffscreen: 'text-muted'
}

const verdictText = computed(() => {
  switch (verdict.value) {
    case 'sending': return t('links.test.sending')
    case 'notRunning': return t('links.test.notRunning')
    case 'noForward': return t('links.test.noForward')
    case 'delivered': return t('links.test.delivered', { topic: deliveredTopic.value, name: props.otherTitle })
    case 'deliveredOffscreen': return t('links.test.deliveredOffscreen', { topic: deliveredTopic.value, name: props.otherTitle })
    default: return ''
  }
})
</script>

<template>
  <div class="test-bar flex shrink-0 flex-col gap-1.5 rounded-lg border border-default bg-elevated/40 p-2">
    <div class="flex items-center gap-1.5">
      <UIcon name="i-lucide-flask-conical" class="size-3.5 shrink-0 text-dimmed" />
      <p class="text-[11px] font-semibold tracking-tight text-highlighted">{{ t('links.test.title') }}</p>
      <span class="ml-auto truncate text-[10px] text-dimmed">{{ t('links.test.hint') }}</span>
    </div>

    <div class="flex flex-wrap items-center gap-1.5">
      <UInput
        v-model="topic"
        size="xs"
        class="min-w-0 flex-1 basis-24"
        :aria-label="t('links.test.topic')"
        :placeholder="t('links.test.topic')"
      />
      <UInput
        v-model="value"
        size="xs"
        class="min-w-0 flex-1 basis-24"
        :aria-label="t('links.test.value')"
        :placeholder="t('links.test.value')"
      />
      <UButton
        size="xs"
        color="neutral"
        variant="subtle"
        icon="i-lucide-send"
        :label="t('links.test.send')"
        :loading="verdict === 'sending'"
        :disabled="!canSend"
        @click="send"
      />
    </div>

    <!-- Only a two-way link can be driven from the far end. -->
    <div v-if="link.bidirectional" class="flex flex-wrap gap-1">
      <button
        type="button"
        class="side-chip"
        :class="{ 'side-chip-on': fromThisSide }"
        :aria-pressed="fromThisSide"
        @click="fromThisSide = true"
      >
        {{ t('links.test.fromThis') }}
      </button>
      <button
        type="button"
        class="side-chip"
        :class="{ 'side-chip-on': !fromThisSide }"
        :aria-pressed="!fromThisSide"
        @click="fromThisSide = false"
      >
        {{ t('links.test.fromOther', { name: otherTitle }) }}
      </button>
    </div>

    <p v-if="verdictText" class="text-[11px] leading-snug" :class="VERDICT_TONE[verdict]" role="status">
      {{ verdictText }}
    </p>
  </div>
</template>

<style scoped>
.side-chip {
  border-radius: 9999px;
  padding: 0.1rem 0.5rem;
  font-size: 10px;
  font-weight: 500;
  color: var(--ui-text-muted);
  background: var(--ui-bg-elevated);
  transition: background 0.12s, color 0.12s;
}
.side-chip-on {
  background: color-mix(in oklch, var(--ui-primary) 16%, transparent);
  color: var(--ui-primary);
}
</style>
