<script setup lang="ts">
// One ballot in the list: what kind of decision it is, how long is left (a live
// clock), where the vote stands, and — when it's yours to cast — the vote itself,
// right here. Opening the proposal is for reading it; voting shouldn't require it.
//
// The card is an <article> rather than a <button> because it holds buttons of its
// own (nested buttons are invalid HTML and swallow each other's clicks); the title
// is the keyboard target that opens it.
import type { DaoProposalView } from '~/dao/types'
import { DAO_KIND_STYLE, daoCountdown, daoElapsed, daoStateColor } from '~/dao/display'
import { castDaoVote } from '~/composables/dao/useDaoProposal'
import { daoErrorCode } from '~/composables/dao/useDao'
import { notify } from '~/utils/notify'

const props = defineProps<{ proposal: DaoProposalView; now: number }>()
const emit = defineEmits<{ open: [id: string]; join: [] }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()

const p = computed(() => props.proposal)
const kind = computed(() => DAO_KIND_STYLE[p.value.kind] ?? DAO_KIND_STYLE.roadmap!)
const total = computed(() => p.value.yesWeight + p.value.noWeight)
const yesPct = computed(() => (total.value ? Math.round((p.value.yesWeight / total.value) * 100) : 0))
const noPct = computed(() => (total.value ? 100 - yesPct.value : 0))

const live = computed(() => p.value.state === 'voting' || p.value.state === 'cooloff')
const deadline = computed(() => (p.value.state === 'cooloff' ? p.value.cooloffEndsAt : p.value.state === 'voting' ? p.value.votingEndsAt : null))
const clock = computed(() => daoCountdown(deadline.value, props.now))
const elapsed = computed(() => {
  if (p.value.state === 'voting') return daoElapsed(p.value.votingAt, p.value.votingEndsAt, props.now)
  if (p.value.state === 'cooloff') return daoElapsed(p.value.votingEndsAt, p.value.cooloffEndsAt, props.now)
  return 0
})

// Votes this card can cast itself: a member's approve/deny on a community ballot.
// Council-only ballots (bounty payouts) and the council veto live in the full view.
const myChoice = ref(p.value.myChoice ?? null)
watch(() => p.value.myChoice, (v) => { if (v !== undefined) myChoice.value = v ?? null })
const member = computed(() => dao.membership.value)
const canVote = computed(() =>
  p.value.state === 'voting' && p.value.governance === 'treasury' && !myChoice.value
  && !!member.value?.linked && (member.value?.mintedWeight ?? 0) > 0
)
const showJoin = computed(() => p.value.state === 'voting' && p.value.governance === 'treasury' && !myChoice.value && !member.value?.linked)
const casting = ref<'approve' | 'deny' | null>(null)
const celebrate = ref(0)

async function vote(choice: 'approve' | 'deny') {
  if (!auth.isAuthenticated.value) return emit('join')
  casting.value = choice
  try {
    if (await castDaoVote(p.value.id, choice) === 'away') return
    myChoice.value = choice
    celebrate.value++
    notify({ level: 'success', title: t(`community.dao.detail.voted.${choice}`) })
    void dao.loadProposals()
  } catch (err) {
    const code = daoErrorCode(err)
    if (code === 'already_voted') myChoice.value = choice
    if (code !== 'rejected') notify({ level: 'error', title: t(`community.dao.errors.${code}`, t('community.dao.errors.unknown')) })
  } finally {
    casting.value = null
  }
}
</script>

<template>
  <article
    class="dao-card group relative cursor-pointer overflow-hidden rounded-xl p-3 transition-colors"
    :class="[`dao-tone--${kind.tone}`, live ? 'dao-card--live' : '']"
    data-testid="dao-proposal-card"
    @click="emit('open', p.id)"
  >
    <CommunityDaoArtKind :kind="p.kind" />
    <!-- The time a ballot has used, as a hairline along the top. -->
    <div v-if="live" class="dao-card__elapsed absolute inset-x-0 top-0 h-0.5" :style="{ transform: `scaleX(${elapsed})` }" aria-hidden="true" />

    <div class="relative flex items-center gap-2">
      <span class="dao-card__kind flex size-7 shrink-0 items-center justify-center rounded-lg">
        <UIcon :name="kind.icon" class="size-3.5" />
      </span>
      <div class="flex min-w-0 flex-1 items-center gap-1.5">
        <span class="dao-card__kind-label truncate text-[10.5px] font-semibold uppercase tracking-[0.06em]">{{ t(`community.dao.kinds.${p.kind}`) }}</span>
        <UBadge :color="daoStateColor(p.state)" variant="subtle" size="sm" class="shrink-0">
          <span v-if="p.state === 'voting'" class="dao-card__live-dot mr-1 inline-block size-1.5 rounded-full bg-current" />
          {{ t(`community.dao.states.${p.state}`) }}
        </UBadge>
      </div>
      <span
        v-if="clock"
        class="flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-semibold tabular-nums"
        :class="clock.ms < 60_000 ? 'bg-error/10 text-error' : 'bg-elevated text-highlighted'"
        data-testid="dao-card-clock"
      >
        <UIcon name="i-lucide-timer" class="size-3" />
        {{ clock.label }}
      </span>
    </div>

    <button
      type="button"
      class="relative mt-2 block w-full text-left text-[13px] font-semibold leading-snug text-highlighted outline-none focus-visible:underline"
      @click.stop="emit('open', p.id)"
    >
      <span class="line-clamp-2">{{ p.title }}</span>
    </button>
    <p class="mt-0.5 truncate text-[11px] text-dimmed">
      <span v-if="p.authorUsername">@{{ p.authorUsername }} · </span>{{ new Date(p.createdAt).toLocaleDateString() }}
    </p>

    <!-- Where it stands -->
    <div class="mt-2.5">
      <div class="dao-card__bar flex h-2 overflow-hidden rounded-full bg-elevated">
        <div class="dao-card__yes h-full transition-[width] duration-500" :style="{ width: `${yesPct}%` }" />
        <div class="dao-card__no h-full transition-[width] duration-500" :style="{ width: `${noPct}%` }" />
      </div>
      <div class="mt-1 flex items-center justify-between gap-2 text-[10.5px] tabular-nums">
        <span v-if="total" class="font-semibold text-primary">{{ t('community.dao.preview.for', { n: yesPct }) }}</span>
        <span v-else class="text-dimmed">{{ live ? t('dao.card.noVotesYet') : t('dao.card.noVotes') }}</span>
        <span class="flex items-center gap-1.5 text-dimmed">
          <UAvatarGroup v-if="p.voters?.length" size="3xs" :max="5" data-testid="dao-card-voters">
            <UAvatar v-for="v in p.voters" :key="v.userId ?? v.username ?? ''" :src="v.avatarUrl ?? undefined" :alt="v.username ?? '?'" />
          </UAvatarGroup>
          {{ t('community.dao.card.votes', { n: p.voterCount }) }}
        </span>
      </div>
    </div>

    <!-- Your part. The burst lives on this stable wrapper: the buttons it celebrates
         are gone by the time it fires. -->
    <div class="relative">
    <CommunityDaoBurst :trigger="celebrate" />
    <div v-if="myChoice" class="dao-card__voted mt-2.5 flex items-center gap-1.5 text-[11px] font-medium" :class="myChoice === 'approve' ? 'text-primary' : 'text-muted'">
      <UIcon name="i-lucide-check-circle-2" class="size-3.5" />
      {{ t(`dao.card.youVoted.${myChoice}`) }}
    </div>
    <div v-else-if="canVote" class="mt-2.5 grid grid-cols-2 gap-1.5" @click.stop>
      <UButton
        size="sm"
        block
        icon="i-lucide-thumbs-up"
        :loading="casting === 'approve'"
        :disabled="!!casting"
        :label="t('dao.card.yes')"
        data-testid="dao-card-yes"
        @click="vote('approve')"
      />
      <UButton
        size="sm"
        block
        color="neutral"
        variant="soft"
        icon="i-lucide-thumbs-down"
        :loading="casting === 'deny'"
        :disabled="!!casting"
        :label="t('dao.card.no')"
        data-testid="dao-card-no"
        @click="vote('deny')"
      />
    </div>
    <button
      v-else-if="showJoin"
      type="button"
      class="mt-2.5 flex w-full items-center justify-center gap-1.5 rounded-lg border border-dashed border-primary/40 px-2 py-1.5 text-[11px] font-medium text-primary hover:bg-primary/5"
      @click.stop="emit('join')"
    >
      <UIcon name="i-lucide-vote" class="size-3.5" />
      {{ t('dao.card.joinToVote') }}
    </button>
    <p v-else-if="p.state === 'cooloff'" class="mt-2.5 flex items-center gap-1.5 text-[11px] text-muted">
      <UIcon name="i-lucide-shield" class="size-3.5 shrink-0" />
      {{ t('dao.card.cooloff') }}
    </p>
    </div>
  </article>
</template>

<style scoped>
.dao-card {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-card:hover {
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--dao-tone) 45%, var(--ui-border));
}

.dao-card--live {
  background:
    linear-gradient(180deg, color-mix(in oklch, var(--dao-tone) 7%, transparent), transparent 55%),
    color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
}

.dao-card__elapsed {
  transform-origin: left;
  background: linear-gradient(90deg, color-mix(in oklch, var(--dao-tone) 40%, transparent), var(--dao-tone));
  transition: transform 1s linear;
}

.dao-card__kind {
  color: var(--dao-tone);
  background: color-mix(in oklch, var(--dao-tone) 14%, transparent);
}

.dao-card__kind-label {
  color: color-mix(in oklch, var(--dao-tone) 80%, var(--ui-text-muted));
}

.dao-card__yes {
  background: var(--ui-primary);
}

/* The tally sweeps in once, when the card first appears. */
.dao-card__bar {
  animation: dao-bar-in 0.9s cubic-bezier(0.22, 1, 0.36, 1) 0.1s both;
}

.dao-card__voted {
  animation: dao-voted-in 0.45s cubic-bezier(0.34, 1.56, 0.64, 1) both;
}

@keyframes dao-bar-in {
  from { clip-path: inset(0 100% 0 0 round 9999px); }
  to { clip-path: inset(0 0 0 0 round 9999px); }
}

@keyframes dao-voted-in {
  from { opacity: 0; transform: scale(0.85); }
  to { opacity: 1; transform: none; }
}

.dao-card__no {
  background: color-mix(in oklch, var(--ui-error) 65%, transparent);
}

.dao-card__live-dot {
  animation: dao-card-blink 1.6s ease-in-out infinite;
  animation-play-state: paused;
}

/* Only while the DAO tab is on screen (DaoTab sets .dao-visible). */
:global(.dao-visible) .dao-card__live-dot {
  animation-play-state: running;
}

@keyframes dao-card-blink {
  50% { opacity: 0.3; }
}

@media (prefers-reduced-motion: reduce) {
  .dao-card__bar,
  .dao-card__voted { animation: none; }
  .dao-card__live-dot { animation: none; }
  .dao-card__elapsed { transition: none; }
}

</style>
