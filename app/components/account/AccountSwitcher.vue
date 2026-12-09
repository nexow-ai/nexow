<script setup lang="ts">
// On-device account switcher: card grid of stored accounts, switch silently,
// add another, or remove one from this device. Shown in AccountPanel and
// optionally in the header quick-switch popover.
import { notify } from '~/utils/notify'
import type { StoredAccount, StoredAccountStats } from '~/accounts/db'
import { putAccount } from '~/accounts/db'
import { fetchAccountCardStats } from '~/accounts/cardStats'
import { normalizePlanKey, type PlanKey } from '~/billing/plans'
import { REPUTATION_LEVELS } from '~/utils/reputation'
import type { Database } from '~/types/database.types'

withDefaults(
  defineProps<{
    /** Panel chrome row: toggle matches `.chrome-panel-subheader` height; list sits below. */
    embedded?: boolean
  }>(),
  { embedded: false }
)

const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const supabase = useSupabaseClient<Database>()
const supabaseUser = useSupabaseUser()
const credits = useCredits()
const {
  accounts,
  activeId,
  busy,
  switchTo,
  beginAddAccount,
  removeAccount,
  labelFor
} = useAccounts()

const removeOpen = ref(false)
const removeTarget = ref<string | null>(null)
const expanded = ref(true)
/** Live/cached social counts keyed by userId — seeded from StoredAccount.stats. */
const statsById = ref<Record<string, StoredAccountStats>>({})
/** Live/cached plan keyed by userId — seeded from StoredAccount.planKey. */
const planById = ref<Record<string, PlanKey>>({})
let statsRequestSeq = 0

const currentId = computed(() => auth.userId.value ?? activeId.value)

const EMPTY_STATS: StoredAccountStats = {
  posts: 0,
  followers: 0,
  likes: 0,
  friends: 0,
  reputation: 0
}

/** Compact social counts under each row's identity (plan + reputation stay on the right). */
const STAT_ITEMS = [
  { key: 'friends' as const, icon: 'i-lucide-users', labelKey: 'account.switcher.stats.friends' },
  { key: 'followers' as const, icon: 'i-lucide-user-check', labelKey: 'account.switcher.stats.followers' },
  { key: 'likes' as const, icon: 'i-lucide-heart', labelKey: 'account.switcher.stats.likes' },
  { key: 'posts' as const, icon: 'i-lucide-file-text', labelKey: 'account.switcher.stats.posts' }
]

function accountLabel(a: StoredAccount): string {
  if (a.username) return `@${a.username}`
  return a.displayName || a.email || t('account.switcher.unnamed')
}

/** Primary title on the card — prefer a human name over the @handle. */
function accountTitle(a: StoredAccount): string {
  return a.displayName || (a.username ? `@${a.username}` : a.email) || t('account.switcher.unnamed')
}

/** Secondary line under the title — @handle when the title is a display name. */
function accountSubtitle(a: StoredAccount): string | null {
  if (a.displayName && a.username) return `@${a.username}`
  if (a.displayName && a.email) return a.email
  if (a.username && a.email) return a.email
  return null
}

function isActive(userId: string): boolean {
  return userId === currentId.value
}

function statsFor(userId: string): StoredAccountStats {
  const raw = statsById.value[userId]
    ?? accounts.value.find((a) => a.userId === userId)?.stats
  if (!raw) return EMPTY_STATS
  // Older cached rows predate `reputation` — fill the gap without wiping others.
  return {
    posts: raw.posts ?? 0,
    followers: raw.followers ?? 0,
    likes: raw.likes ?? 0,
    friends: raw.friends ?? 0,
    reputation: raw.reputation ?? 0
  }
}

function planFor(a: StoredAccount): PlanKey {
  if (isActive(a.userId) && credits.loaded.value) {
    return normalizePlanKey(credits.plan.value)
  }
  return planById.value[a.userId]
    ?? a.planKey
    ?? 'free'
}

function reputationLevel(points: number): (typeof REPUTATION_LEVELS)[number]['id'] {
  let level = REPUTATION_LEVELS[0]!
  for (const candidate of REPUTATION_LEVELS) {
    if (points >= candidate.min) level = candidate
  }
  return level.id
}

function fmtCount(n: number): string {
  if (n < 1000) return String(n)
  if (n < 10_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

async function refreshCardStats() {
  if (!import.meta.client || !expanded.value) return
  const seq = ++statsRequestSeq
  const rows = accounts.value
  // Seed from the registry so cards aren't empty while the network round-trips.
  const seeded: Record<string, StoredAccountStats> = { ...statsById.value }
  const seededPlans: Record<string, PlanKey> = { ...planById.value }
  for (const a of rows) {
    if (a.stats) seeded[a.userId] = { ...EMPTY_STATS, ...a.stats }
    if (a.planKey) seededPlans[a.userId] = a.planKey
  }
  statsById.value = seeded
  planById.value = seededPlans

  // Active account plan comes from /api/billing/balance (owner-only).
  if (currentId.value) {
    await credits.load()
    if (seq !== statsRequestSeq) return
    if (credits.loaded.value) {
      const livePlan = normalizePlanKey(credits.plan.value)
      planById.value = { ...planById.value, [currentId.value]: livePlan }
    }
  }

  await Promise.all(rows.map(async (a) => {
    const active = a.userId === currentId.value
    try {
      const live = await fetchAccountCardStats(supabase, a.userId, {
        owner: active,
        createdAt: active
          ? (supabaseUser.value as { created_at?: string } | null)?.created_at
          : null
      })
      if (seq !== statsRequestSeq) return
      const cached = seeded[a.userId] ?? a.stats
      const next: StoredAccountStats = {
        posts: live.posts,
        followers: live.followers,
        likes: live.likes,
        // Friends + reputation are owner-only — keep the cached value for
        // parked accounts instead of writing a false 0.
        friends: active ? live.friends : (cached?.friends ?? 0),
        reputation: active ? live.reputation : (cached?.reputation ?? 0)
      }
      statsById.value = { ...statsById.value, [a.userId]: next }
      const nextPlan = active && credits.loaded.value
        ? normalizePlanKey(credits.plan.value)
        : (planById.value[a.userId] ?? a.planKey ?? 'free')
      if (active) planById.value = { ...planById.value, [a.userId]: nextPlan }
      const prev = a.stats
      const changed = !prev
        || prev.posts !== next.posts
        || prev.followers !== next.followers
        || prev.likes !== next.likes
        || prev.friends !== next.friends
        || (prev.reputation ?? 0) !== next.reputation
        || (a.planKey ?? 'free') !== nextPlan
      if (changed) {
        await putAccount({ ...a, stats: next, planKey: nextPlan })
      }
    } catch {
      // Keep whatever was seeded; a transient error shouldn't blank the card.
    }
  }))
}

// Watch identity keys (not the full account rows) so persisting stats can't loop.
const accountIds = computed(() => accounts.value.map((a) => a.userId).join(','))
watch(
  [accountIds, expanded, currentId],
  () => { void refreshCardStats() },
  { immediate: true }
)

async function onSwitch(userId: string) {
  if (isActive(userId) || busy.value) return
  await switchTo(userId)
}

async function onAdd() {
  if (busy.value) return
  await beginAddAccount()
}

function requestRemove(userId: string) {
  removeTarget.value = userId
  removeOpen.value = true
}

async function confirmRemove() {
  const id = removeTarget.value
  if (!id || busy.value) return
  try {
    await removeAccount(id)
    removeOpen.value = false
    removeTarget.value = null
    notify({ level: 'success', title: t('account.switcher.removed') })
  } catch (e) {
    notify({
      level: 'error',
      title: t('account.switcher.removeFailed'),
      description: e instanceof Error ? e.message : String(e)
    })
  }
}

const removeLabel = computed(() => {
  const id = removeTarget.value
  if (!id) return ''
  const row = accounts.value.find((a) => a.userId === id)
  return row ? labelFor(row) : ''
})
</script>

<template>
  <div
    class="flex shrink-0 flex-col"
    :class="embedded ? '' : 'gap-1'"
  >
    <UiPanelSubheader v-if="embedded" class="accounts-switcher-subheader !items-center">
      <button
        type="button"
        class="flex h-6 w-full min-w-0 items-center justify-between gap-2 rounded-md px-1.5 text-left transition-colors hover:bg-elevated/50"
        :aria-expanded="expanded"
        :aria-label="expanded ? t('account.switcher.collapse') : t('account.switcher.expand')"
        @click="expanded = !expanded"
      >
        <!-- One line, ellipsised: in a narrow sidebar the title wrapped onto two
             lines inside a 16px button and spilled over the bar's edges. -->
        <span class="flex min-w-0 items-center gap-1.5">
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3 shrink-0 text-dimmed transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
            :class="expanded ? 'rotate-0' : '-rotate-90'"
          />
          <span class="truncate whitespace-nowrap text-[10px] font-semibold uppercase tracking-wide text-dimmed">
            {{ t('account.switcher.title') }}
          </span>
        </span>
        <span class="flex h-4 min-w-4 shrink-0 items-center justify-center rounded-full bg-elevated px-1 text-[10px] font-semibold tabular-nums text-muted">
          {{ accounts.length }}
        </span>
      </button>
    </UiPanelSubheader>
    <button
      v-else
      type="button"
      class="flex w-full items-center justify-between gap-2 rounded-md px-1 py-0.5 text-left transition-colors hover:bg-elevated/50"
      :aria-expanded="expanded"
      :aria-label="expanded ? t('account.switcher.collapse') : t('account.switcher.expand')"
      @click="expanded = !expanded"
    >
      <span class="flex min-w-0 items-center gap-1">
        <UIcon
          name="i-lucide-chevron-down"
          class="size-3 shrink-0 text-dimmed transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)]"
          :class="expanded ? 'rotate-0' : '-rotate-90'"
        />
        <span class="text-[10px] font-semibold uppercase tracking-wide text-dimmed">
          {{ t('account.switcher.title') }}
        </span>
      </span>
      <span class="shrink-0 text-[10px] font-semibold tabular-nums text-dimmed">
        {{ accounts.length }}
      </span>
    </button>

    <div
      class="accounts-slot"
      :class="{ 'accounts-slot--open': expanded }"
      :aria-hidden="!expanded"
    >
      <div class="accounts-slot-inner">
        <!-- A grid that only splits once there is room: one column at the panel's
             normal width (and in the header popover), several when the panel is
             maximized — see .accounts-body. -->
        <div
          class="accounts-body gap-x-2 gap-y-1"
          :class="embedded ? 'border-b border-default px-2 py-1.5' : ''"
        >
          <!-- Rows: avatar · identity + social counts · plan · reputation.
               Social strip stays one line so several parked accounts remain
               scannable (friends are owner-only — parked rows keep cache). -->
          <div
            v-for="(a, i) in accounts"
            :key="a.userId"
            class="group relative min-w-0 overflow-hidden rounded-lg border transition-colors"
            :class="isActive(a.userId)
              ? 'account-row--active border-primary/35 bg-primary/[0.06]'
              : 'border-default bg-elevated/25 hover:border-primary/30 hover:bg-elevated/50'"
            :style="{ '--stagger': `${i * 40}ms` }"
          >
            <span
              v-if="isActive(a.userId)"
              class="account-row-shine pointer-events-none absolute inset-0"
              aria-hidden="true"
            />
            <button
              type="button"
              class="relative z-[1] flex h-full w-full items-center gap-2.5 px-2.5 py-2 text-left disabled:opacity-60"
              :disabled="busy || !expanded"
              :tabindex="expanded ? undefined : -1"
              :aria-current="isActive(a.userId) ? 'true' : undefined"
              @click="onSwitch(a.userId)"
            >
              <UAvatar
                :src="a.avatarUrl ?? undefined"
                :alt="accountLabel(a)"
                size="sm"
                class="shrink-0 self-start"
              />
              <span class="flex min-w-0 flex-1 flex-col gap-0.5">
                <span class="flex min-w-0 items-center gap-1">
                  <span class="truncate text-xs font-semibold text-highlighted">
                    {{ accountTitle(a) }}
                  </span>
                  <UTooltip v-if="isActive(a.userId)" :text="t('account.switcher.active')">
                    <UIcon
                      name="i-lucide-badge-check"
                      class="size-3.5 shrink-0 text-primary"
                    />
                  </UTooltip>
                </span>
                <span
                  v-if="accountSubtitle(a)"
                  class="truncate text-[10px] text-muted"
                >
                  {{ accountSubtitle(a) }}
                </span>
                <span
                  v-else-if="a.email && accountTitle(a) !== a.email"
                  class="truncate text-[10px] text-muted"
                >
                  {{ a.email }}
                </span>
                <span class="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                  <UTooltip
                    v-for="item in STAT_ITEMS"
                    :key="item.key"
                    :text="t(item.labelKey)"
                  >
                    <span
                      class="inline-flex items-center gap-0.5 text-[10px] text-dimmed"
                      :aria-label="`${t(item.labelKey)}: ${fmtCount(statsFor(a.userId)[item.key])}`"
                    >
                      <UIcon :name="item.icon" class="size-3 shrink-0" />
                      <span class="font-medium tabular-nums text-muted">
                        {{ fmtCount(statsFor(a.userId)[item.key]) }}
                      </span>
                    </span>
                  </UTooltip>
                </span>
              </span>
              <span class="inline-flex shrink-0 items-center gap-1.5 self-start pt-0.5">
                <UTooltip :text="t(`account.plans.items.${planFor(a)}.name`)">
                  <span
                    class="inline-flex shrink-0"
                    :aria-label="t(`account.plans.items.${planFor(a)}.name`)"
                  >
                    <ThemesTierMark :tier="planFor(a)" :size="12" :animated="false" />
                  </span>
                </UTooltip>
                <UTooltip :text="t('account.switcher.stats.reputation')">
                  <span class="inline-flex shrink-0 items-center gap-1 text-[10px] text-dimmed">
                    <AccountReputationHex
                      icon="i-lucide-award"
                      :variant="reputationLevel(statsFor(a.userId).reputation)"
                      size="sm"
                    />
                    <span class="font-semibold tabular-nums text-highlighted">
                      {{ fmtCount(statsFor(a.userId).reputation) }}
                    </span>
                  </span>
                </UTooltip>
              </span>
            </button>
            <UButton
              v-if="accounts.length > 1"
              icon="i-lucide-x"
              color="neutral"
              variant="ghost"
              size="xs"
              square
              class="absolute right-1 top-1/2 z-[1] -translate-y-1/2 bg-elevated opacity-0 transition-opacity group-hover:opacity-100 focus-visible:opacity-100"
              :aria-label="t('account.switcher.removeFromDevice', { account: accountLabel(a) })"
              :disabled="busy || !expanded"
              :tabindex="expanded ? undefined : -1"
              @click="requestRemove(a.userId)"
            />
          </div>

          <button
            type="button"
            class="flex items-center gap-2.5 rounded-lg border border-dashed border-default px-2.5 py-2 text-muted transition-colors hover:border-primary/35 hover:bg-elevated/40 hover:text-highlighted disabled:opacity-60"
            :style="{ '--stagger': `${accounts.length * 40}ms` }"
            :disabled="busy || !expanded"
            :tabindex="expanded ? undefined : -1"
            @click="onAdd"
          >
            <span class="flex size-8 shrink-0 items-center justify-center rounded-full border border-dashed border-default">
              <UIcon name="i-lucide-plus" class="size-4" />
            </span>
            <span class="text-xs">{{ t('account.switcher.addAccount') }}</span>
          </button>
        </div>
      </div>
    </div>

    <UiModal
      :open="removeOpen"
      :title="t('account.switcher.removeTitle')"
      :description="t('account.switcher.removeDescription', { account: removeLabel })"
      @update:open="(v: boolean) => { removeOpen = v; if (!v) removeTarget = null }"
    >
      <template #body>
        <div class="flex justify-end gap-2">
          <UButton
            :label="t('account.switcher.removeCancel')"
            color="neutral"
            variant="ghost"
            size="sm"
            :disabled="busy"
            @click="removeOpen = false"
          />
          <UButton
            :label="t('account.switcher.removeConfirm')"
            color="error"
            variant="subtle"
            size="sm"
            :loading="busy"
            @click="confirmRemove"
          />
        </div>
      </template>
    </UiModal>
  </div>
</template>

<style scoped>
/* Disclosure toggle is not a tab strip — keep the chrome rule, drop the primary glow. */
:deep(.accounts-switcher-subheader) {
  border-bottom-color: var(--ui-border);
  box-shadow: none;
}
/* Jump-free disclosure: 0fr → 1fr animates row height (same recipe as PlansTab / AgentsHarnessDrawer). */
.accounts-slot {
  display: grid;
  grid-template-rows: 0fr;
  opacity: 0;
  pointer-events: none;
  transition:
    grid-template-rows 0.34s cubic-bezier(0.22, 1, 0.36, 1),
    opacity 0.22s ease;
}
.accounts-slot--open {
  grid-template-rows: 1fr;
  opacity: 1;
  pointer-events: auto;
}
.accounts-slot-inner {
  min-height: 0;
  overflow: hidden;
}
.accounts-body {
  /* 20rem cards: a 384px panel holds one, a maximized panel lays them out in rows.
     min(100%, …) keeps a single column from overflowing a narrower host. */
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 20rem), 1fr));
  align-items: stretch;
  transform: translateY(-6px);
  transition: transform 0.34s cubic-bezier(0.22, 1, 0.36, 1);
}
.accounts-slot--open .accounts-body {
  transform: translateY(0);
}
.accounts-slot--open .accounts-body > * {
  animation: accounts-card-in 0.36s cubic-bezier(0.22, 1, 0.36, 1) both;
  animation-delay: var(--stagger, 0ms);
}
@keyframes accounts-card-in {
  from {
    opacity: 0;
    transform: translateY(8px) scale(0.97);
  }
  to {
    opacity: 1;
    transform: translateY(0) scale(1);
  }
}
/* Active account — soft primary sheen that sweeps across the row. */
.account-row--active {
  box-shadow:
    inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 18%, transparent),
    0 0 18px -10px color-mix(in oklch, var(--ui-primary) 55%, transparent);
}
.account-row-shine {
  background: linear-gradient(
    115deg,
    transparent 28%,
    color-mix(in oklch, var(--ui-primary) 22%, transparent) 42%,
    rgb(255 255 255 / 0.22) 50%,
    color-mix(in oklch, var(--ui-primary) 18%, transparent) 58%,
    transparent 72%
  );
  transform: translateX(-130%);
  animation: account-row-shine 3.8s ease-in-out infinite;
}
@keyframes account-row-shine {
  0%, 52% {
    transform: translateX(-130%);
  }
  78%, 100% {
    transform: translateX(130%);
  }
}
@media (prefers-reduced-motion: reduce) {
  .accounts-slot,
  .accounts-body {
    transition: none;
  }
  .accounts-body {
    transform: none;
  }
  .accounts-slot--open .accounts-body > * {
    animation: none;
  }
  .account-row-shine {
    display: none;
  }
  .account-row--active {
    box-shadow: none;
  }
}
</style>
