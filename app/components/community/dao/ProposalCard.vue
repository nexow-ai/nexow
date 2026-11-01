<script setup lang="ts">
// One ballot in the list: title, kind, state, the approve/deny bar and the time
// left. Real tallies from the chain mirror (dao_proposals).
import type { DaoProposalView } from '~/dao/types'
import { daoStateColor, daoTimeLeft } from '~/dao/display'

const props = defineProps<{ proposal: DaoProposalView }>()
defineEmits<{ open: [id: string] }>()

const { t } = useI18n({ useScope: 'global' })

const total = computed(() => props.proposal.yesWeight + props.proposal.noWeight)
const approvePct = computed(() => (total.value ? Math.round((props.proposal.yesWeight / total.value) * 100) : 0))
const stateColor = computed(() => daoStateColor(props.proposal.state))
const ends = computed(() => {
  const p = props.proposal
  const at = p.state === 'cooloff' ? p.cooloffEndsAt : p.state === 'voting' ? p.votingEndsAt : null
  return at ? daoTimeLeft(at, t) : null
})
</script>

<template>
  <button
    type="button"
    class="proposal-card w-full rounded-xl border border-default bg-elevated/30 px-3 py-2.5 text-left transition hover:border-primary/40 hover:bg-elevated/60"
    @click="$emit('open', proposal.id)"
  >
    <div class="flex items-start justify-between gap-2">
      <p class="min-w-0 flex-1 text-[12px] font-medium leading-snug text-highlighted">{{ proposal.title }}</p>
      <span class="shrink-0 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
        {{ t(`community.dao.kinds.${proposal.kind}`) }}
      </span>
    </div>
    <div class="mt-2 h-1.5 overflow-hidden rounded-full bg-elevated">
      <div class="h-full rounded-full bg-primary/70 transition-[width]" :style="{ width: `${approvePct}%` }" />
    </div>
    <div class="mt-1.5 flex items-center justify-between gap-2 text-[10px] tabular-nums text-dimmed">
      <span class="flex items-center gap-1.5">
        <UBadge :color="stateColor" variant="subtle" size="sm">{{ t(`community.dao.states.${proposal.state}`) }}</UBadge>
        <span v-if="total" class="font-medium text-primary/80">{{ t('community.dao.preview.for', { n: approvePct }) }}</span>
      </span>
      <span class="truncate">
        {{ ends ?? t('community.dao.card.votes', { n: proposal.voterCount }) }}
      </span>
    </div>
  </button>
</template>
