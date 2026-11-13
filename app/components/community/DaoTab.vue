<script setup lang="ts">
// The Nexow DAO tab. Until this deployment's DAO is bootstrapped (env) and
// migrated (0179–0181), it shows the pre-launch teaser. Once live, one scroll:
//
//   hero      — the DAO, its network, the treasury and the pulse (Hero.vue)
//   your vote — the path to one, or the strip once you hold it (Onboard.vue)
//   sections  — Vote / Treasury / You, a sticky switcher over the content
//
// plus the proposal view (a modal `/?community=dao&proposal=<id>` opens directly)
// and the composer. Governance itself is on chain (SPL Governance on Solana); this
// surface only ever asks the server to build transactions and the member's wallet to
// sign them.
//
// A phone without an injected wallet votes and joins by round trips to the Phantom
// app; the page that comes back is a cold load, and this tab is what finishes the
// job (useDao().resumeFromLink) — then reopens the ballot the vote was cast on.
import type { DaoProposalKind } from '~/dao/payload'
import { notify } from '~/utils/notify'

const props = defineProps<{ initialProposalId?: string | null }>()

const { t } = useI18n({ useScope: 'global' })
const dao = useDao()
const auth = useAuth()
const route = useRoute()
const router = useRouter()
const { urlSync } = useUrlBehavior()

type Inner = 'proposals' | 'treasury' | 'you'
const inner = ref<Inner>('proposals')
const innerItems = computed(() => [
  { value: 'proposals', label: t('dao.tabs.vote'), icon: 'i-lucide-vote' },
  { value: 'treasury', label: t('community.dao.tabs.treasury'), icon: 'i-lucide-vault' },
  { value: 'you', label: t('community.dao.tabs.you'), icon: 'i-lucide-user-round' }
])

const root = ref<HTMLElement | null>(null)
const scroller = ref<HTMLElement | null>(null)
const onboard = ref<HTMLElement | null>(null)
const sections = ref<HTMLElement | null>(null)
const now = useDaoClock(root)

// Animations (hero orbit, live dots) run only while the tab is actually on screen.
// The live surface renders only once the config has loaded, so the element is
// followed as it appears rather than read once at mount.
const visible = ref(false)
let observer: IntersectionObserver | null = null
watch(root, (el) => {
  observer?.disconnect()
  observer = null
  visible.value = false
  if (!el) return
  if (typeof IntersectionObserver === 'undefined') {
    visible.value = true
    return
  }
  observer = new IntersectionObserver((entries) => { visible.value = entries.some(e => e.isIntersecting) })
  observer.observe(el)
}, { flush: 'post' })

const openProposalId = ref<string | null>(props.initialProposalId ?? null)
const composerOpen = ref(false)
const composerKind = ref<DaoProposalKind | undefined>(undefined)

watch(() => props.initialProposalId, (id) => {
  if (id) openProposalId.value = id
})

// Mirror the open proposal into the URL so the address bar is always a shareable
// link to what is on screen (and clear it when the detail closes).
watch(openProposalId, (id) => {
  if (!import.meta.client || route.path !== '/') return
  if (!urlSync.value) return
  const current = route.query.proposal ? String(route.query.proposal) : null
  if (current === id) return
  const query = { ...route.query }
  if (id) query.proposal = id
  else delete query.proposal
  void router.replace({ query })
})

async function resume() {
  const { outcome, proposalId, code } = await dao.resumeFromLink()
  if (outcome === 'joined') notify({ level: 'success', title: t('dao.onboard.joined', { n: dao.membership.value?.mintedWeight ?? 0 }) })
  else if (outcome === 'continue') notify({ level: 'info', title: t('dao.onboard.linked') })
  else if (outcome === 'voted') {
    notify({ level: 'success', title: t('dao.card.voteLanded') })
    if (proposalId) openProposalId.value = proposalId
  } else if (outcome === 'failed') {
    notify({ level: 'error', title: t(`community.dao.errors.${code ?? 'unknown'}`, t('community.dao.errors.unknown')) })
    if (proposalId) openProposalId.value = proposalId
  }
}

onMounted(async () => {
  await dao.load()
  if (!dao.enabled.value) return
  dao.startRealtime()
  // The reply from a Phantom trip needs the member's session to file it.
  if (auth.isAuthenticated.value) await resume()
  else {
    const stop = watch(() => auth.isAuthenticated.value, (v) => {
      if (!v) return
      stop()
      void resume()
    })
  }
})
onBeforeUnmount(() => {
  dao.stopRealtime()
  observer?.disconnect()
})
watch(() => auth.isAuthenticated.value, () => void dao.loadMembership())

function compose(kind?: DaoProposalKind) {
  composerKind.value = kind
  composerOpen.value = true
}

function onCreated(id: string) {
  composerOpen.value = false
  inner.value = 'proposals'
  openProposalId.value = id
  void dao.loadProposals()
  void dao.loadMembership()
}

/** "Join to vote" from anywhere below: bring the path to a vote into view. */
function toJoin() {
  onboard.value?.scrollIntoView({ behavior: 'smooth', block: 'start' })
}

/** "N ballots need your vote": the ballots, in view. */
function toBallots() {
  inner.value = 'proposals'
  void nextTick(() => sections.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
}
</script>

<template>
  <CommunityDaoTeaser v-if="!dao.enabled.value" :reason="dao.config.value?.reason" />
  <div
    v-else
    ref="root"
    class="dao-live @container/dao flex h-full flex-col overflow-hidden"
    :class="{ 'dao-visible': visible }"
  >
    <div ref="scroller" class="min-h-0 flex-1 overflow-y-auto pb-6">
      <CommunityDaoHero />

      <div ref="onboard" class="scroll-mt-2">
        <CommunityDaoOnboard @vote="toBallots" />
      </div>

      <div ref="sections" class="sticky top-0 z-10 mt-3 scroll-mt-0 bg-default/85 px-3 py-2 backdrop-blur-md">
        <UiSegmentedControl v-model="inner" :items="innerItems" size="xs" fill />
      </div>

      <div class="px-3 pt-1">
        <CommunityDaoProposalList
          v-if="inner === 'proposals'"
          :now="now"
          @open="openProposalId = $event"
          @compose="compose"
          @join="toJoin"
        />
        <CommunityDaoTreasury v-else-if="inner === 'treasury'" @open="openProposalId = $event" />
        <CommunityDaoYou v-else :now="now" @open="openProposalId = $event" @compose="compose()" />
      </div>
    </div>

    <CommunityDaoProposalDetail v-model:proposal-id="openProposalId" :now="now" />
    <CommunityDaoProposalComposer v-model:open="composerOpen" :initial-kind="composerKind" @created="onCreated" />
  </div>
</template>

<style>
/* Proposal-kind tones, shared by every DAO surface (cards, templates, detail). */
.dao-tone--violet { --dao-tone: oklch(0.62 0.19 293); }
.dao-tone--emerald { --dao-tone: oklch(0.65 0.15 163); }
.dao-tone--amber { --dao-tone: oklch(0.72 0.16 70); }
.dao-tone--sky { --dao-tone: oklch(0.66 0.14 235); }
.dao-tone--rose { --dao-tone: oklch(0.64 0.19 12); }
</style>
