<script setup lang="ts">
// The ballot: what's open now (newest first), then the decisions already made. An
// empty ballot isn't a dead end — it offers the four kinds of proposal as starting
// points, each opening the composer on that kind. Proposing needs gold reputation
// (on-chain weight ≥ the governance minimum) and one live proposal at a time; when
// that's what stands in the way, the list says so instead of greying a button out.
import type { DaoProposalKind } from '~/dao/payload'
import { DAO_KIND_STYLE } from '~/dao/display'
import { DAO_PROPOSE_MIN_WEIGHT } from '~/dao/weight'

defineProps<{ now: number }>()
const emit = defineEmits<{ open: [id: string]; compose: [kind?: DaoProposalKind]; join: [] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const showClosed = ref(false)

const canCompose = computed(() => !!dao.membership.value?.canPropose && !dao.membership.value?.activeProposalId)
const blocker = computed(() => {
  const m = dao.membership.value
  if (!auth.isAuthenticated.value) return t('community.dao.list.hintSignIn')
  if (!m?.linked) return t('community.dao.list.hintJoin')
  if (m.activeProposalId) return t('community.dao.list.hintActive')
  if (!m.canPropose) return t('community.dao.list.hintWeight', { n: DAO_PROPOSE_MIN_WEIGHT })
  return ''
})

const TEMPLATES: DaoProposalKind[] = ['roadmap', 'grant', 'bounty', 'revenue_share']

function compose(kind?: DaoProposalKind) {
  if (!canCompose.value) {
    // The one thing in the way is joining: do that rather than explain it.
    if (!auth.isAuthenticated.value || !dao.membership.value?.linked) emit('join')
    return
  }
  emit('compose', kind)
}
</script>

<template>
  <div class="flex flex-col gap-2">
    <div class="flex items-center justify-between gap-2 px-0.5">
      <p class="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">
        {{ t('community.dao.list.live') }}
        <span v-if="dao.live.value.length" class="rounded-full bg-primary/12 px-1.5 text-[10px] tabular-nums text-primary">{{ dao.live.value.length }}</span>
      </p>
      <UTooltip :text="blocker" :disabled="canCompose || !blocker">
        <UButton
          size="xs"
          icon="i-lucide-plus"
          :variant="canCompose ? 'solid' : 'soft'"
          :color="canCompose ? 'primary' : 'neutral'"
          :label="t('community.dao.list.new')"
          data-testid="dao-new-proposal"
          @click="compose()"
        />
      </UTooltip>
    </div>

    <div v-if="dao.loading.value && !dao.live.value.length" class="flex flex-col gap-2" aria-busy="true">
      <div v-for="i in 2" :key="i" class="dao-skeleton h-[118px] rounded-xl" />
    </div>

    <!-- Empty ballot: start one -->
    <div v-else-if="!dao.live.value.length" class="dao-empty rounded-xl p-3" data-testid="dao-empty">
      <div class="flex flex-col items-center gap-1 pb-1 pt-2 text-center">
        <CommunityDaoArtEmpty variant="ballot" />
        <p class="dao-display text-[15px] font-semibold text-highlighted">{{ t('dao.list.emptyTitle') }}</p>
        <p class="max-w-[34ch] text-[11.5px] leading-snug text-muted">{{ t('dao.list.emptyBody') }}</p>
      </div>
      <div class="mt-3 grid grid-cols-2 gap-1.5 @4xl/dao:grid-cols-4">
        <button
          v-for="k in TEMPLATES"
          :key="k"
          type="button"
          class="dao-template relative flex flex-col items-start gap-1 overflow-hidden rounded-lg p-2 text-left transition-colors"
          :class="`dao-tone--${DAO_KIND_STYLE[k]!.tone}`"
          @click="compose(k)"
        >
          <CommunityDaoArtKind :kind="k" class="dao-template__art" />
          <span class="dao-template__icon relative flex size-6 items-center justify-center rounded-md">
            <UIcon :name="DAO_KIND_STYLE[k]!.icon" class="size-3.5" />
          </span>
          <span class="relative text-[11.5px] font-semibold text-highlighted">{{ t(`dao.list.templates.${k}.title`) }}</span>
          <span class="relative text-[10.5px] leading-snug text-muted">{{ t(`dao.list.templates.${k}.body`) }}</span>
        </button>
      </div>
      <p v-if="blocker" class="mt-2 flex items-start gap-1.5 text-[10.5px] leading-snug text-dimmed">
        <UIcon name="i-lucide-info" class="mt-px size-3 shrink-0" />
        {{ blocker }}
      </p>
    </div>

    <TransitionGroup v-else name="dao-list" tag="div" class="grid gap-2 @4xl/dao:grid-cols-2 @7xl/dao:grid-cols-3">
      <CommunityDaoProposalCard
        v-for="proposal in dao.live.value"
        :key="proposal.id"
        :proposal="proposal"
        :now="now"
        @open="emit('open', $event)"
        @join="emit('join')"
      />
    </TransitionGroup>

    <button
      v-if="dao.closed.value.length"
      type="button"
      class="mt-2 flex items-center gap-1 px-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed hover:text-muted"
      :aria-expanded="showClosed"
      @click="showClosed = !showClosed"
    >
      <UIcon :name="showClosed ? 'i-lucide-chevron-down' : 'i-lucide-chevron-right'" class="size-3.5" />
      {{ t('community.dao.list.closed', { n: dao.closed.value.length }) }}
    </button>
    <div v-if="showClosed" class="grid gap-2 @4xl/dao:grid-cols-2 @7xl/dao:grid-cols-3">
      <CommunityDaoProposalCard
        v-for="proposal in dao.closed.value"
        :key="proposal.id"
        :proposal="proposal"
        :now="now"
        @open="emit('open', $event)"
      />
    </div>
  </div>
</template>

<style scoped>
.dao-empty {
  background: color-mix(in oklch, var(--ui-bg-elevated) 35%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-template {
  background: color-mix(in oklch, var(--ui-bg) 70%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-template:hover {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--dao-tone) 50%, var(--ui-border));
  background: color-mix(in oklch, var(--dao-tone) 6%, var(--ui-bg));
}

.dao-template__art {
  width: 96px;
  top: 2px;
  right: -14px;
}

.dao-template__icon {
  color: var(--dao-tone);
  background: color-mix(in oklch, var(--dao-tone) 14%, transparent);
}

.dao-skeleton {
  background: linear-gradient(90deg, var(--ui-bg-elevated) 0%, color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent) 50%, var(--ui-bg-elevated) 100%);
  background-size: 200% 100%;
  animation: dao-shimmer 1.4s ease-in-out infinite;
  opacity: 0.6;
}

@keyframes dao-shimmer {
  to { background-position: -200% 0; }
}

.dao-list-enter-active,
.dao-list-leave-active {
  transition: opacity 0.25s ease, transform 0.25s ease;
}

.dao-list-enter-from,
.dao-list-leave-to {
  opacity: 0;
  transform: translateY(6px);
}

@media (prefers-reduced-motion: reduce) {
  .dao-skeleton { animation: none; }
}

</style>
