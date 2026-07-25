<script setup lang="ts">
// Interactive starter recipes for first-time bot builders. One tap fills a valid
// BotBuilder (no AI required) so the empty Build tab isn't a blank graph + prompt.
import {
  availableStarters,
  connectionForStarter,
  type BotStarter,
  type StarterConnection
} from '~/bots/starters'
import type { BotBuilder } from '~/bots/builder'

const props = defineProps<{
  connections?: StarterConnection[]
  /** Highlight a just-applied recipe id. */
  activeId?: string | null
}>()

const emit = defineEmits<{
  apply: [builder: BotBuilder, starter: BotStarter]
}>()

const { t } = useI18n({ useScope: 'global' })

const starters = computed(() => availableStarters(props.connections ?? []))

function apply(starter: BotStarter) {
  const connection = connectionForStarter(starter, props.connections ?? [])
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

    <div class="grid grid-cols-1 gap-1.5">
      <button
        v-for="s in starters"
        :key="s.id"
        type="button"
        class="group flex items-start gap-2.5 rounded-xl border px-2.5 py-2 text-left transition"
        :class="activeId === s.id
          ? 'border-primary/60 bg-primary/10 ring-1 ring-primary/30'
          : 'border-default bg-elevated/40 hover:border-primary/40 hover:bg-primary/5'"
        @click="apply(s)"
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
        </span>
      </button>
    </div>
  </div>
</template>
