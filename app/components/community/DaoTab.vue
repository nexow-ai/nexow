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

type Inner = 'proposals' | 'people' | 'insights' | 'nxw' | 'treasury' | 'you'
const inner = ref<Inner>('proposals')
const innerItems = computed(() => [
  { value: 'proposals', label: t('dao.tabs.vote'), icon: 'i-lucide-vote' },
  { value: 'people', label: t('dao.tabs.people'), icon: 'i-lucide-users-round' },
  { value: 'insights', label: t('dao.tabs.insights'), icon: 'i-lucide-chart-column' },
  { value: 'nxw', label: t('dao.tabs.nxw'), icon: 'i-lucide-coins' },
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

/** The wide layout (the panel maximized, ≥ 56rem like the CSS): the side column gets
 *  the glance cards. The root appears only once the config loads, so it's followed. */
const rootWidth = ref(0)
let sizer: ResizeObserver | null = null
watch(root, (el) => {
  sizer?.disconnect()
  sizer = null
  if (!el) return
  rootWidth.value = el.clientWidth
  if (typeof ResizeObserver === 'undefined') return
  sizer = new ResizeObserver(() => { rootWidth.value = el.clientWidth })
  sizer.observe(el)
}, { flush: 'post' })
onBeforeUnmount(() => sizer?.disconnect())
const wide = computed(() => rootWidth.value >= 896)

/** Open a section and bring it into view. */
function toSection(section: Inner) {
  inner.value = section
  void nextTick(() => sections.value?.scrollIntoView({ behavior: 'smooth', block: 'start' }))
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
      <!-- Narrow (the side panel): one column. Wide (the panel maximized): the DAO and
           your vote side by side, sections across, content in grids. -->
      <div class="dao-shell mx-auto w-full">
      <div class="dao-top">
        <CommunityDaoHero class="dao-top__hero" :active="visible" :now="now" @ballots="toBallots" />

        <div ref="onboard" class="dao-top__side scroll-mt-2">
          <CommunityDaoOnboard @vote="toBallots" />
          <CommunityDaoGlance v-if="wide" @people="toSection('people')" @nxw="toSection('nxw')" />
        </div>
      </div>

      <div ref="sections" class="dao-sections sticky top-0 z-10 mt-3 scroll-mt-0 bg-default/85 px-3 py-2 backdrop-blur-md">
        <UiSegmentedControl v-model="inner" :items="innerItems" size="xs" fill />
      </div>

      <div class="dao-content px-3 pt-1">
        <CommunityDaoProposalList
          v-if="inner === 'proposals'"
          :now="now"
          @open="openProposalId = $event"
          @compose="compose"
          @join="toJoin"
        />
        <CommunityDaoPeople v-else-if="inner === 'people'" @join="toJoin" />
        <CommunityDaoInsights v-else-if="inner === 'insights'" />
        <CommunityDaoNxw v-else-if="inner === 'nxw'" />
        <CommunityDaoTreasury v-else-if="inner === 'treasury'" @open="openProposalId = $event" />
        <CommunityDaoYou v-else :now="now" @open="openProposalId = $event" @compose="compose()" />
      </div>
      </div>
    </div>

    <CommunityDaoProposalDetail v-model:proposal-id="openProposalId" :now="now" />
    <CommunityDaoProposalComposer v-model:open="composerOpen" :initial-kind="composerKind" @created="onCreated" />
    <!-- Solflare, Phantom, MetaMask…: every wallet action in the DAO asks through this. -->
    <WalletPicker />
  </div>
</template>

<style>
/* The DAO's own voice: a geometric display face for names and numbers (loaded on
   demand by @nuxt/fonts), over the app's text face for everything you read. */
.dao-live {
  --dao-font-display: "Sora", var(--font-sans, ui-sans-serif), system-ui, sans-serif;
}
.dao-display,
.dao-live .dao-insight__figure {
  font-family: var(--dao-font-display);
  letter-spacing: -0.02em;
}

/* Wide (the panel maximized, or a big screen): hero and your vote side by side, the
   content capped to a readable width and centred. */
.dao-shell {
  max-width: 1360px;
}
@container dao (min-width: 56rem) {
  .dao-top {
    display: grid;
    grid-template-columns: minmax(0, 1.55fr) minmax(20rem, 1fr);
    align-items: start;
    gap: 0.25rem;
    padding-top: 0.5rem;
  }
  .dao-top__side {
    position: sticky;
    top: 0.75rem;
  }
  .dao-sections {
    padding-inline: 0.75rem;
  }
}

/* Chart colours, validated with the dataviz palette checks (OKLab ΔE, CVD, contrast):
   approve/deny ΔE 9.4 (deutan) light, 8.6 (protan) dark; dark mode is its own steps
   from the same ramps, not an inversion. Levels are ordinal: one green ramp, light→dark. */
:root {
  --dao-c-yes: #00c950;
  --dao-c-no: #e34948;
  --dao-c-accent: #00a63e;
  --dao-c-grid: color-mix(in oklch, var(--ui-border) 85%, transparent);
  --dao-c-seq-1: #7bf1a8;
  --dao-c-seq-2: #05df72;
  --dao-c-seq-3: #00a63e;
  --dao-c-seq-4: #016630;
}
.dark {
  --dao-c-yes: #008300;
  --dao-c-no: #e66767;
  --dao-c-accent: #00a63e;
  --dao-c-seq-1: #016630;
  --dao-c-seq-2: #008236;
  --dao-c-seq-3: #00a63e;
  --dao-c-seq-4: #05df72;
}

/* One tooltip look for every DAO chart: value first, label second. */
.dao-chart__tip {
  position: absolute;
  top: -4px;
  z-index: 10;
  display: flex;
  flex-direction: column;
  gap: 1px;
  translate: -50% -100%;
  pointer-events: none;
  white-space: nowrap;
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 10.5px;
  color: var(--ui-text-muted);
  background: var(--ui-bg);
  box-shadow: 0 6px 18px -8px rgb(0 0 0 / 0.35), inset 0 0 0 1px var(--ui-border);
}
.dao-chart__tip strong {
  font-size: 12px;
  color: var(--ui-text-highlighted);
}

/* Proposal-kind tones, shared by every DAO surface (cards, templates, detail). */
.dao-tone--violet { --dao-tone: oklch(0.62 0.19 293); }
.dao-tone--emerald { --dao-tone: oklch(0.65 0.15 163); }
.dao-tone--amber { --dao-tone: oklch(0.72 0.16 70); }
.dao-tone--sky { --dao-tone: oklch(0.66 0.14 235); }
.dao-tone--rose { --dao-tone: oklch(0.64 0.19 12); }
</style>
