<script setup lang="ts">
// The people behind the votes. Who voted today (faces, with a live ring); a podium for
// the three biggest voices; then everyone else by voting power, each with the badges
// they've earned and their voting streak. Your own row is marked, and if you're not on
// the board yet it says what gets you there. Public data (GET /api/dao/people).
import type { DaoPerson } from '~/dao/types'
import { DAO_BADGE_STYLE, daoFaceAlt, daoPersonName } from '~/dao/display'
import { compact } from '~/dao/charts'

const emit = defineEmits<{ join: [] }>()

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const dao = useDao()
const people = useDaoPeople()

onMounted(() => void people.load())
// A vote landing anywhere moves streaks and "today": refresh when tallies move.
watch(() => [...dao.live.value, ...dao.closed.value].reduce((n, p) => n + p.voterCount, 0), () => void people.load())

const data = computed(() => people.data.value)
const board = computed(() => data.value?.leaderboard ?? [])
const podium = computed(() => {
  const [first, second, third] = board.value
  // Visual order: 2nd, 1st, 3rd.
  return [
    second && { person: second, rank: 2 },
    first && { person: first, rank: 1 },
    third && { person: third, rank: 3 }
  ].filter(Boolean) as { person: DaoPerson; rank: number }[]
})
const rest = computed(() => board.value.slice(3))
const topWeight = computed(() => Math.max(1, ...board.value.map(p => p.weight)))
const isMe = (p: DaoPerson) => !!p.userId && p.userId === auth.userId.value
const myRank = computed(() => {
  const i = board.value.findIndex(isMe)
  return i < 0 ? null : i + 1
})
const linked = computed(() => !!dao.membership.value?.linked)

const level = (l: string) => t(`account.reputation.level.${l}`, l)
</script>

<template>
  <div class="flex flex-col gap-3" data-testid="dao-people">
    <div v-if="!data && !people.failed.value" class="flex flex-col gap-3" aria-busy="true">
      <div class="dao-skel h-20 rounded-2xl" />
      <div class="dao-skel h-44 rounded-2xl" />
    </div>

    <div v-else-if="!board.length" class="dao-people-empty flex flex-col items-center gap-2 rounded-2xl px-4 py-6 text-center">
      <CommunityDaoArtEmpty variant="people" />
      <p class="dao-display text-[15px] font-semibold text-highlighted">{{ t('dao.people.emptyTitle') }}</p>
      <p class="max-w-[30ch] text-[12px] leading-snug text-muted">{{ t('dao.people.emptyBody') }}</p>
      <UButton v-if="!linked" class="mt-1" icon="i-lucide-wallet" :label="t('dao.people.beFirst')" @click="emit('join')" />
    </div>

    <div v-else class="grid gap-3 @4xl/dao:grid-cols-2 @4xl/dao:items-start">
      <div class="flex flex-col gap-3">
      <!-- Who voted today -->
      <section class="dao-people-card flex items-center gap-3 rounded-2xl p-3" data-testid="dao-active-today">
        <div class="relative shrink-0">
          <span class="dao-people-pulse absolute inset-0 rounded-full" aria-hidden="true" />
          <span class="relative flex size-9 items-center justify-center rounded-full bg-primary/12 text-primary">
            <UIcon name="i-lucide-activity" class="size-4" />
          </span>
        </div>
        <div class="min-w-0 flex-1">
          <p class="text-[12.5px] font-semibold text-highlighted">
            {{ t('dao.people.activeToday', { n: data!.activeTodayCount }, data!.activeTodayCount) }}
          </p>
          <p class="text-[11px] text-dimmed">{{ t('dao.people.activeSub', { n: data!.members }, data!.members) }}</p>
        </div>
        <UAvatarGroup v-if="data!.activeToday.length" size="sm" :max="5" class="shrink-0">
          <UAvatar
            v-for="p in data!.activeToday"
            :key="p.wallet"
            :src="p.avatarUrl ?? undefined"
            :alt="daoFaceAlt(p)"
            :title="daoPersonName(p)"
          />
        </UAvatarGroup>
      </section>

      <!-- The podium -->
      <section class="dao-people-card rounded-2xl px-3 pb-3 pt-4" data-testid="dao-podium">
        <p class="mb-3 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('dao.people.topVoices') }}</p>
        <div class="flex items-end justify-center gap-2">
          <div
            v-for="slot in podium"
            :key="slot.person.wallet"
            class="dao-podium flex min-w-0 flex-1 flex-col items-center"
            :class="[`dao-podium--${slot.rank}`, isMe(slot.person) ? 'dao-podium--me' : '']"
          >
            <div class="relative">
              <UAvatar
                :src="slot.person.avatarUrl ?? undefined"
                :alt="daoFaceAlt(slot.person)"
                :size="slot.rank === 1 ? '2xl' : 'xl'"
                class="dao-podium__avatar"
              />
              <span class="dao-podium__medal absolute -bottom-1 left-1/2 flex size-5 -translate-x-1/2 items-center justify-center rounded-full text-[10px] font-bold">{{ slot.rank }}</span>
            </div>
            <p class="mt-2 w-full truncate text-center text-[12px] font-semibold text-highlighted">{{ daoPersonName(slot.person) }}</p>
            <p class="text-[10.5px] text-dimmed">{{ level(slot.person.level) }}</p>
            <div class="dao-podium__step mt-2 flex w-full flex-col items-center justify-start rounded-t-xl pt-2">
              <span class="dao-display text-[18px] font-bold leading-none text-highlighted">{{ compact(slot.person.weight) }}</span>
              <span class="mt-0.5 text-[9.5px] uppercase tracking-[0.08em] text-dimmed">{{ t('dao.people.votesUnit') }}</span>
            </div>
          </div>
        </div>
      </section>

      </div>
      <div class="flex flex-col gap-3">
      <!-- Everyone else -->
      <section v-if="rest.length" class="dao-people-card overflow-hidden rounded-2xl" data-testid="dao-leaderboard">
        <ol>
          <li
            v-for="(p, i) in rest"
            :key="p.wallet"
            class="dao-row flex items-center gap-2.5 px-3 py-2"
            :class="isMe(p) ? 'dao-row--me' : ''"
          >
            <span class="w-5 shrink-0 text-right text-[11px] font-semibold tabular-nums text-dimmed">{{ i + 4 }}</span>
            <UAvatar :src="p.avatarUrl ?? undefined" :alt="daoFaceAlt(p)" size="sm" />
            <div class="min-w-0 flex-1">
              <p class="flex items-center gap-1.5 text-[12.5px] font-medium text-highlighted">
                <span class="truncate">{{ daoPersonName(p) }}</span>
                <UBadge v-if="isMe(p)" size="sm" variant="subtle" class="shrink-0">{{ t('dao.people.you') }}</UBadge>
              </p>
              <div class="mt-1 h-1 overflow-hidden rounded-full bg-elevated">
                <div class="dao-row__bar h-full rounded-full" :style="{ width: `${Math.max(4, (p.weight / topWeight) * 100)}%` }" />
              </div>
            </div>
            <span v-if="p.streak >= 2" class="flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-warning" :title="t('dao.people.streakTip', { n: p.streak })">
              <UIcon name="i-lucide-flame" class="size-3.5" />{{ p.streak }}
            </span>
            <span class="hidden shrink-0 items-center gap-0.5 @sm/dao:flex">
              <span
                v-for="b in p.badges.slice(0, 3)"
                :key="b"
                class="dao-badge flex size-5 items-center justify-center rounded-md"
                :class="`dao-tone--${DAO_BADGE_STYLE[b].tone}`"
                :title="t(`dao.badges.${b}`)"
              >
                <UIcon :name="DAO_BADGE_STYLE[b].icon" class="size-3" />
              </span>
            </span>
            <span class="w-10 shrink-0 text-right text-[12px] font-semibold tabular-nums text-highlighted">{{ compact(p.weight) }}</span>
          </li>
        </ol>
      </section>

      <!-- Badges of the podium, spelled out: what there is to earn. -->
      <section class="dao-people-card rounded-2xl p-3">
        <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('dao.people.badgesTitle') }}</p>
        <ul class="mt-2 grid grid-cols-2 gap-1.5 @lg/dao:grid-cols-4">
          <li v-for="(style, key) in DAO_BADGE_STYLE" :key="key" class="flex items-center gap-2 rounded-lg px-2 py-1.5" :class="`dao-tone--${style.tone}`">
            <span class="dao-badge flex size-6 shrink-0 items-center justify-center rounded-md"><UIcon :name="style.icon" class="size-3.5" /></span>
            <span class="min-w-0 text-[11px] leading-tight text-muted">{{ t(`dao.badges.${key}`) }}</span>
          </li>
        </ul>
      </section>

      <p v-if="linked && !myRank" class="px-1 text-center text-[11px] text-dimmed">{{ t('dao.people.notRanked') }}</p>
      </div>
    </div>
  </div>
</template>

<style scoped>
.dao-people-card,
.dao-people-empty {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-people-pulse {
  background: color-mix(in oklch, var(--ui-primary) 30%, transparent);
  animation: dao-people-ping 2.4s cubic-bezier(0, 0, 0.2, 1) infinite;
  animation-play-state: paused;
}

:global(.dao-visible) .dao-people-pulse {
  animation-play-state: running;
}

@keyframes dao-people-ping {
  75%, 100% { transform: scale(1.7); opacity: 0; }
}

.dao-podium__avatar {
  box-shadow: 0 0 0 2px var(--ui-bg), 0 0 0 4px var(--dao-podium-ring);
}

.dao-podium--1 { --dao-podium-ring: oklch(0.8 0.15 85); --dao-podium-h: 72px; }
.dao-podium--2 { --dao-podium-ring: oklch(0.82 0.02 250); --dao-podium-h: 52px; }
.dao-podium--3 { --dao-podium-ring: oklch(0.68 0.11 55); --dao-podium-h: 40px; }

.dao-podium__medal {
  color: oklch(0.25 0.03 85);
  background: var(--dao-podium-ring);
  box-shadow: 0 0 0 2px var(--ui-bg);
}

.dao-podium__step {
  height: var(--dao-podium-h);
  background: linear-gradient(180deg, color-mix(in oklch, var(--dao-podium-ring) 26%, transparent), transparent);
  box-shadow: inset 0 1px 0 color-mix(in oklch, var(--dao-podium-ring) 60%, transparent);
  animation: dao-podium-rise 0.8s cubic-bezier(0.22, 1, 0.36, 1) both;
  transform-origin: bottom;
}

.dao-podium--1 .dao-podium__step { animation-delay: 0.12s; }
.dao-podium--3 .dao-podium__step { animation-delay: 0.24s; }

@keyframes dao-podium-rise {
  from { transform: scaleY(0.2); opacity: 0; }
}

.dao-podium--me .dao-podium__step {
  box-shadow: inset 0 1px 0 var(--ui-primary), inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 40%, transparent);
}

.dao-row + .dao-row {
  border-top: 1px solid color-mix(in oklch, var(--ui-border) 70%, transparent);
}

.dao-row--me {
  background: color-mix(in oklch, var(--ui-primary) 7%, transparent);
}

.dao-row__bar {
  background: linear-gradient(90deg, color-mix(in oklch, var(--ui-primary) 45%, transparent), var(--ui-primary));
}

.dao-badge {
  color: var(--dao-tone);
  background: color-mix(in oklch, var(--dao-tone) 15%, transparent);
}

.dao-skel {
  background: linear-gradient(90deg, var(--ui-bg-elevated) 0%, color-mix(in oklch, var(--ui-bg-elevated) 40%, transparent) 50%, var(--ui-bg-elevated) 100%);
  background-size: 200% 100%;
  animation: dao-people-skel 1.4s ease-in-out infinite;
  opacity: 0.6;
}

@keyframes dao-people-skel { to { background-position: -200% 0; } }

@media (prefers-reduced-motion: reduce) {
  .dao-people-pulse,
  .dao-podium__step,
  .dao-skel { animation: none; }
}
</style>
