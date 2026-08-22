<script setup lang="ts">
// The template gallery — one tap fills a valid BotBuilder (no AI required).
//
// Grouped BY DOMAIN (markets / weather / planet / attention / your connections) rather
// than as one "ready to run" list. That is not decoration: the catalog's job is to teach
// what a bot CAN watch, and a flat list of twelve reads as twelve variations on whatever
// the first one was — which, when they were all crypto, is exactly what people concluded.
// The headings are the message.
//
// Connection-powered templates are always visible so users discover them; without a
// matching connection they render locked and clicking one emits `connect` so the panel
// can walk the user to the cloud-connections card instead of silently doing nothing.
import {
  starterDomains,
  starterConnectionFor,
  starterUnlocked,
  type BotStarter,
  type StarterConnection,
  type StarterRequirement
} from '~/bots/starters'
import type { BotBuilder } from '~/bots/builder'

const props = defineProps<{
  connections?: StarterConnection[]
  /** Highlight a just-applied template id. */
  activeId?: string | null
}>()

const emit = defineEmits<{
  apply: [builder: BotBuilder, starter: BotStarter]
  /** A locked template was tapped — guide the user to connect the missing piece. */
  connect: [requires: StarterRequirement]
}>()

const { t } = useI18n({ useScope: 'global' })

const domains = starterDomains()
const conns = computed(() => props.connections ?? [])

const unlocked = (s: BotStarter) => starterUnlocked(s, conns.value)

function pick(starter: BotStarter) {
  if (!unlocked(starter)) {
    emit('connect', starter.requires)
    return
  }
  const connection = starterConnectionFor(starter, conns.value)
  emit('apply', starter.build({ connection }), starter)
}
</script>

<template>
  <div class="flex flex-col gap-2" data-bots-starters>
    <div class="flex items-center gap-2 px-0.5">
      <UIcon name="i-lucide-sparkles" class="size-3.5 shrink-0 text-primary" />
      <span class="text-[11px] font-semibold uppercase tracking-wide text-highlighted">{{ t('bots.starters.title') }}</span>
    </div>
    <p class="px-0.5 text-[11px] leading-snug text-muted">{{ t('bots.starters.subtitle') }}</p>

    <template v-for="g in domains" :key="g.domain">
      <div class="mt-0.5 flex items-center gap-1.5 px-0.5">
        <UIcon
          v-if="g.domain === 'connected'"
          name="i-lucide-cloud-cog"
          class="size-3 text-muted"
          aria-hidden="true"
        />
        <span v-else class="size-1.5 rounded-full bg-success" aria-hidden="true" />
        <span class="text-[10px] font-semibold uppercase tracking-wide text-muted">
          {{ t('bots.starters.domains.' + g.domain) }}
        </span>
      </div>
      <div class="grid grid-cols-1 gap-1.5">
        <button
          v-for="s in g.starters"
          :key="s.id"
          type="button"
          class="group flex items-start gap-2.5 rounded-xl border px-2.5 py-2 text-left transition"
          :class="activeId === s.id
            ? 'border-primary/60 bg-primary/10 ring-1 ring-primary/30'
            : 'border-default bg-elevated/40 hover:border-primary/40 hover:bg-primary/5'"
          :data-starter-locked="!unlocked(s) || undefined"
          @click="pick(s)"
        >
          <span
            class="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg transition"
            :class="activeId === s.id ? 'bg-primary/20 text-primary' : 'bg-default text-muted group-hover:text-primary'"
          >
            <UIcon :name="s.icon" class="size-4" />
          </span>
          <span class="min-w-0 flex-1">
            <span class="flex items-center gap-1.5">
              <span class="truncate text-[13px] font-semibold text-highlighted">{{ t(s.titleKey) }}</span>
              <UIcon name="i-lucide-chevron-right" class="ml-auto size-3.5 shrink-0 text-dimmed opacity-0 transition group-hover:opacity-100" />
            </span>
            <span class="mt-0.5 block text-[11px] leading-snug text-muted">{{ t(s.bodyKey) }}</span>
            <span
              v-if="!unlocked(s)"
              class="mt-1 inline-flex items-center gap-1 rounded-full border border-dashed border-default px-1.5 py-0.5 text-[10px] text-dimmed transition group-hover:border-primary/40 group-hover:text-primary"
            >
              <UIcon name="i-lucide-lock" class="size-2.5" />
              {{ s.requires === 'db' ? t('bots.starters.lockedDb') : t('bots.starters.lockedAccount') }}
            </span>
          </span>
        </button>
      </div>
    </template>
  </div>
</template>
