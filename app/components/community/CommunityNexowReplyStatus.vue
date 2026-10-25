<script setup lang="ts">
// The line under a message that asked @nexow: "Nexow is writing…" for every reader,
// or — for the person who asked, and only them — why no reply came and what to do.
import type { NexowReplyView } from '~/composables/community/useNexowReplies'

const props = defineProps<{ view: NexowReplyView }>()
const emit = defineEmits<{ (e: 'retry'): void }>()

const { t } = useI18n({ useScope: 'global' })
const { openPlansSection } = useAccount()

const message = computed(() => {
  if (props.view.kind === 'writing') return t('community.nexow.writing')
  switch (props.view.code) {
    case 'rate_limited': return t('community.nexow.rateLimited')
    case 'busy': return t('community.nexow.busy')
    case 'not_public': return t('community.nexow.notPublic')
    case 'insufficient_credits': return t('community.nexow.noCredits')
    default: return t('community.nexow.failed')
  }
})
const outOfCredits = computed(() => props.view.kind === 'failed' && props.view.code === 'insufficient_credits')
</script>

<template>
  <div
    class="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]"
    :class="view.kind === 'writing' ? 'text-primary' : 'text-dimmed'"
    :role="view.kind === 'writing' ? 'status' : undefined"
    aria-live="polite"
  >
    <UIcon
      :name="view.kind === 'writing' ? 'i-lucide-sparkles' : 'i-lucide-circle-alert'"
      class="size-3.5 shrink-0"
      :class="{ 'animate-pulse': view.kind === 'writing' }"
    />
    <span>{{ message }}</span>
    <UButton
      v-if="outOfCredits"
      :label="t('community.nexow.getCredits')"
      color="primary"
      variant="link"
      size="3xs"
      class="px-0"
      @click="openPlansSection('packs')"
    />
    <UButton
      v-if="view.kind === 'failed' && view.canRetry"
      :label="t('community.nexow.retry')"
      icon="i-lucide-rotate-ccw"
      color="neutral"
      variant="ghost"
      size="3xs"
      @click="emit('retry')"
    />
  </div>
</template>
