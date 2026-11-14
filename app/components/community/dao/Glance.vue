<script setup lang="ts">
// The wide layout's side column, under your membership: the top voices at a glance and
// the NXW token with its mint button, each a door into its section. Only rendered when
// the DAO has room (DaoTab shows it at the wide breakpoint).
import { daoFaceAlt, daoPersonName } from '~/dao/display'
import { compact } from '~/dao/charts'

const emit = defineEmits<{ people: []; nxw: [] }>()

const { t } = useI18n({ useScope: 'global' })
const people = useDaoPeople()
const nxw = useNxw()

onMounted(() => {
  void people.load()
  if (!nxw.info.value) void nxw.load()
})

const top = computed(() => (people.data.value?.leaderboard ?? []).slice(0, 5))
const info = computed(() => nxw.info.value)
</script>

<template>
  <div class="mx-3 mt-2 flex flex-col gap-2" data-testid="dao-glance">
    <section v-if="top.length" class="dao-glance rounded-2xl p-3">
      <header class="flex items-center justify-between gap-2">
        <p class="text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('dao.people.topVoices') }}</p>
        <UButton size="xs" variant="link" color="neutral" trailing-icon="i-lucide-arrow-right" :label="t('dao.glance.all')" @click="emit('people')" />
      </header>
      <ol class="mt-1 flex flex-col">
        <li v-for="(p, i) in top" :key="p.wallet" class="flex items-center gap-2 py-1">
          <span class="w-3 text-right text-[10.5px] font-semibold tabular-nums text-dimmed">{{ i + 1 }}</span>
          <UAvatar :src="p.avatarUrl ?? undefined" :alt="daoFaceAlt(p)" size="2xs" />
          <span class="min-w-0 flex-1 truncate text-[12px] text-highlighted">{{ daoPersonName(p) }}</span>
          <UIcon v-if="p.streak >= 3" name="i-lucide-flame" class="size-3 shrink-0 text-warning" />
          <span class="dao-display shrink-0 text-[12px] font-bold tabular-nums text-highlighted">{{ compact(p.weight) }}</span>
        </li>
      </ol>
    </section>

    <section v-if="info?.live" class="dao-glance dao-glance--nxw flex items-center gap-3 rounded-2xl p-3">
      <CommunityDaoCoin :size="40" />
      <div class="min-w-0 flex-1">
        <p class="dao-display text-[18px] font-bold leading-none text-highlighted">{{ compact(info.supply) }} <span class="text-[11px] font-semibold text-muted">NXW</span></p>
        <p class="mt-0.5 text-[10.5px] text-dimmed">{{ t('dao.glance.nxwSub') }}</p>
      </div>
      <UButton size="sm" icon="i-lucide-sparkles" :label="t('dao.glance.mint')" @click="emit('nxw')" />
    </section>
  </div>
</template>

<style scoped>
.dao-glance {
  background: color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
  box-shadow: inset 0 0 0 1px var(--ui-border);
}

.dao-glance--nxw {
  background:
    radial-gradient(90% 120% at 0% 50%, color-mix(in oklch, var(--dao-c-accent) 14%, transparent), transparent 70%),
    color-mix(in oklch, var(--ui-bg-elevated) 38%, transparent);
}
</style>
