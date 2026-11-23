<script setup lang="ts">
// A panel of the canvas as a page of the app shell: /copilot, /marketplace,
// /connectors, /settings, /account, /widgets (paths in PANEL_ACTIONS).
//
// The page renders the panel's OWN component in page mode (usePanelPage) — not a
// copy — so it shares every store with the side panel: the Copilot conversation in
// progress, a setting changed, a connection added are the same on both. What the
// page adds is the layout (full width, its tabs as a top row or a side list) and the
// tab in the address bar: /settings/themes opens Themes, and picking a tab writes it.
//
// The panels are account surfaces: the page waits for the account to boot, exactly
// as the canvas does, and a signed-out visitor is invited to sign in in its place.
import { PANEL_ACTIONS } from '~/composables/ui-chrome/usePanels'
import { PANEL_PAGES, resolvePageTab } from '~/composables/ui-chrome/panelPages'
import { loadPanelChunk } from '~/composables/ui-chrome/panelChunks'
import { providePanelLife } from '~/composables/ui-chrome/usePanelLife'
import type { Component, ShallowRef } from 'vue'

const props = defineProps<{ panelId: string }>()

const def = PANEL_PAGES[props.panelId]!
const action = PANEL_ACTIONS.find(a => a.id === props.panelId)!
const basePath = action.path!

const { t } = useI18n({ useScope: 'global' })
const route = useRoute()
const router = useRouter()
const { bootState } = useAppBoot()
const { openAuth } = useAuthModal()

const title = computed(() => t(`header.${action.labelKey}`))
useHead(() => ({ title: title.value }))

// Page mode for the panel inside, and its data loads released at once: a page is
// on screen from the moment it mounts (there is no slide-in to wait for).
// The content width, for the bodies that size their grids on it (see usePanelPage).
const content = ref<HTMLElement | null>(null)
const contentWidth = ref(0)
providePanelPage({ sidenav: def.sidenav, width: contentWidth })
if (import.meta.client) {
  let observer: ResizeObserver | null = null
  watch(content, (el) => {
    observer?.disconnect()
    if (!el) return
    observer = new ResizeObserver(([entry]) => { contentWidth.value = Math.round(entry?.contentRect.width ?? 0) })
    observer.observe(el)
  })
  onBeforeUnmount(() => observer?.disconnect())
}
providePanelLife({ settled: ref(true), activated: ref(true) })

const panel: ShallowRef<Component | undefined> = shallowRef()
const ready = computed(() => bootState.value === 'ready')
watch(ready, (on) => {
  if (on && !panel.value) void loadPanelChunk(props.panelId).then((c) => { panel.value = c })
}, { immediate: true })

// --- the tab in the address bar -------------------------------------------------
const tab = def.tab()
const param = computed(() => {
  const raw = route.params.tab
  const value = Array.isArray(raw) ? raw[0] : raw
  return typeof value === 'string' && value ? value : undefined
})

function syncFromUrl() {
  const next = resolvePageTab(def, basePath, param.value, tab.value)
  if (next.tab !== null && tab.value !== next.tab) tab.value = next.tab
  if (route.path !== next.path) void router.replace({ path: next.path, query: route.query })
}
if (import.meta.client) {
  watch(param, syncFromUrl, { immediate: true })
  watch(tab, (value) => {
    if (!def.isTab(value)) return
    const path = `${basePath}/${value}`
    if (route.path !== path) void router.replace({ path, query: route.query })
  })
}

const widthClass = computed(() => {
  switch (def.width) {
    case 'narrow': return 'max-w-5xl'
    case 'medium': return 'max-w-4xl'
    default: return ''
  }
})
</script>

<template>
  <ShellFrame :title="title">
    <div class="flex min-h-0 flex-1 justify-center" :data-panel-page="panelId">
      <!-- Client-only: what shows depends on the session, which the server render
           cannot know (it would always draw the busy state and mismatch). -->
      <ClientOnly>
      <div ref="content" class="flex h-full min-h-0 w-full" :class="widthClass">
        <component :is="panel" v-if="ready && panel" class="h-full" />

        <!-- Signed out: what this page is, and the way in. -->
        <div v-else-if="bootState === 'wall'" class="flex flex-1 items-center justify-center p-6">
          <div class="flex max-w-sm flex-col items-center gap-3 text-center">
            <span class="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
              <UIcon :name="action.icon" class="size-6" />
            </span>
            <h2 class="text-base font-semibold text-highlighted">{{ title }}</h2>
            <p class="text-sm text-muted">{{ t(`header.descriptions.${action.labelKey}`) }}</p>
            <p class="text-sm text-muted">{{ t('header.pageSignIn', { name: title }) }}</p>
            <UButton icon="i-lucide-user-plus" color="primary" @click="openAuth('email')">
              {{ t('account.profile.signUp') }}
            </UButton>
          </div>
        </div>

        <!-- Booting (or the panel's code on its way): the page's own outline, so
             the layout is already where it will be when the panel lands. -->
        <ShellPageSkeleton v-else :title="title" :icon="action.icon" :sidenav="def.sidenav" :grid="def.width === 'full'" />
      </div>
        <template #fallback>
          <div class="flex h-full min-h-0 w-full" :class="widthClass">
            <ShellPageSkeleton :title="title" :icon="action.icon" :sidenav="def.sidenav" :grid="def.width === 'full'" />
          </div>
        </template>
      </ClientOnly>
    </div>

    <!-- What the panel hands its requests to (a listing page, share, send
         privately, install, seller terms), as the canvas does. -->
    <ShellPanelHosts v-if="ready" />
  </ShellFrame>
</template>
