<script setup lang="ts">
// Your membership (wallet, voting power) and the proposals you authored.
import type { DaoProposalView } from '~/dao/types'
import { daoFetch } from '~/composables/dao/useDao'

const emit = defineEmits<{ open: [id: string]; compose: [] }>()
const { t } = useI18n({ useScope: 'global' })
const auth = useAuth()
const mine = ref<DaoProposalView[]>([])

async function loadMine() {
  if (!auth.isAuthenticated.value) {
    mine.value = []
    return
  }
  try {
    mine.value = await daoFetch<DaoProposalView[]>('/api/dao/proposals', { query: { filter: 'mine', limit: 30 } })
  } catch {
    mine.value = []
  }
}

onMounted(loadMine)
watch(() => auth.isAuthenticated.value, loadMine)
</script>

<template>
  <div class="flex flex-col gap-3">
    <CommunityDaoJoinCard />
    <div v-if="mine.length" class="flex flex-col gap-2">
      <p class="px-0.5 text-[11px] font-semibold uppercase tracking-[0.1em] text-dimmed">{{ t('community.dao.you.mine') }}</p>
      <CommunityDaoProposalCard v-for="p in mine" :key="p.id" :proposal="p" @open="emit('open', $event)" />
    </div>
  </div>
</template>
