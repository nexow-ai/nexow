<script setup lang="ts">
// "Just say it" wiring: one sentence in, a resolved plan out.
//
// The picker below this is still the precise way to wire something — but it makes
// you already know WHICH mechanism you want (a widget-to-widget Link vs a rebuild
// against a Connection/Bot/Agent) and WHICH counterpart, before you can say what you
// actually want to happen. This composer inverts that: describe the behaviour, and
// the planner (see ~/codegen/linkPlanContract) resolves the mechanism and the
// counterpart from the same inventory the picker shows.
//
// It resolves only — it never generates. The parent applies the plan, so the
// (expensive, streaming) codegen still runs where it always did, with its own Stop
// button and version history.
import { computed, onMounted, ref } from 'vue'
import { useLinkInventory } from '~/composables/links/useLinkInventory'
import { useLinkPlanAI } from '~/composables/codegen/useLinkPlanAI'
import { getWidgetRecord } from '~/widgets/db'
import type { LinkPlanAttach, LinkPlanLink } from '~/codegen/linkPlanContract'

const props = defineProps<{ widgetId: string, widgetTitle: string }>()

const emit = defineEmits<{ link: [LinkPlanLink], attach: [LinkPlanAttach] }>()

const { t, tm, rt } = useI18n({ useScope: 'global' })
const inventory = useLinkInventory(() => props.widgetId)
const planner = useLinkPlanAI()

const text = ref('')
const notice = ref('')

onMounted(() => {
  void inventory.load()
})

// Examples are worth more than a placeholder here: the whole feature is invisible
// until you believe a sentence is enough. Clicking one fills the box rather than
// submitting, so it can be edited into what the user actually means.
const examples = computed<string[]>(() => {
  // vue-i18n's `tm` return type collapses to `never` for array message leaves.
  const raw = tm('links.nl.examples') as unknown
  if (!Array.isArray(raw)) return []
  return (raw as unknown[]).map((entry) => (typeof entry === 'string' ? entry : rt(entry as never)))
})

const hasInventory = computed(() => inventory.widgets.value.length > 0 || inventory.sources.value.length > 0)
const busy = computed(() => planner.planning.value)
const canSubmit = computed(() => !!text.value.trim() && !busy.value && hasInventory.value)

async function submit() {
  if (!canSubmit.value) return
  notice.value = ''
  const [widgets, record] = await Promise.all([
    inventory.describeWidgets(),
    getWidgetRecord(props.widgetId).catch(() => undefined)
  ])
  const active = record?.versions.find((v) => v.id === record.activeVersionId)
  const plan = await planner.plan({
    request: text.value.trim(),
    self: {
      id: props.widgetId,
      title: props.widgetTitle,
      summary: record?.meta?.description || active?.prompt || undefined
    },
    widgets,
    sources: inventory.describeSources()
  })

  if (!plan) {
    notice.value = planner.error.value ? t('links.nl.failed') : ''
    return
  }
  if (plan.action === 'unsupported') {
    // The parser's own refusals carry a code to translate; a reason the model wrote is
    // already in the user's language (the planner prompt asks for that).
    notice.value = plan.code ? t(`links.nl.reason.${plan.code}`) : plan.reason
    return
  }
  text.value = ''
  if (plan.action === 'link') emit('link', plan)
  else emit('attach', plan)
}
</script>

<template>
  <div class="nl-composer flex shrink-0 flex-col gap-1.5 rounded-lg border border-primary/25 bg-primary/5 p-2">
    <div class="flex items-center gap-1.5">
      <UIcon name="i-lucide-wand-sparkles" class="size-3.5 text-primary" />
      <p class="text-[11px] font-semibold tracking-tight text-highlighted">{{ t('links.nl.title') }}</p>
    </div>

    <UTextarea
      v-model="text"
      size="xs"
      :rows="2"
      autoresize
      :disabled="busy"
      :placeholder="t('links.nl.placeholder')"
      @keydown.enter.meta.prevent="submit"
      @keydown.enter.ctrl.prevent="submit"
    />

    <div v-if="examples.length && !text" class="flex flex-wrap gap-1">
      <button
        v-for="example in examples"
        :key="example"
        type="button"
        class="nl-example"
        :disabled="busy"
        @click="text = example"
      >
        {{ example }}
      </button>
    </div>

    <div class="flex items-center justify-between gap-2">
      <p class="min-w-0 flex-1 truncate text-[10px] text-dimmed">
        {{ hasInventory ? t('links.nl.hint') : t('links.nl.nothingToWire') }}
      </p>
      <UButton
        size="xs"
        color="primary"
        icon="i-lucide-sparkles"
        :loading="planner.planning.value"
        :disabled="!canSubmit"
        @click="submit"
      >
        <span class="flex items-center gap-1.5">
          {{ t('links.nl.submit') }}
          <span v-if="!busy" class="flex items-center gap-0.5 opacity-75">
            <UKbd value="meta" size="sm" />
            <UKbd value="enter" size="sm" />
          </span>
        </span>
      </UButton>
    </div>

    <p v-if="notice" class="text-[11px] leading-snug text-warning" role="status">{{ notice }}</p>
  </div>
</template>

<style scoped>
.nl-example {
  border-radius: 9999px;
  border: 1px solid var(--ui-border);
  padding: 0.1rem 0.45rem;
  font-size: 10px;
  color: var(--ui-text-muted);
  text-align: left;
  transition: background 0.12s, color 0.12s, border-color 0.12s;
}
.nl-example:hover:not(:disabled) {
  border-color: color-mix(in oklch, var(--ui-primary) 45%, var(--ui-border));
  color: var(--ui-text-highlighted);
}
.nl-example:disabled {
  opacity: 0.5;
}
</style>
