<script setup lang="ts">
// The widgets side panel shell: header, the On canvas / Library / Marketplace / Groups
// tab bar, and the active tab body. Each tab owns its own data + actions; this
// file only loads the persisted stores when the panel opens and switches between them.
// (The Marketplace was a top-level panel from 2026-08 to 2026-12-06; it is a tab here
// again, LibraryMarketplaceTab.vue, in the slot the Apps tab had. A
// "Links" tab used to live here too: an account-wide roll-call of every inter-widget
// Link, detached from the widgets it wires. Links are per-widget data, so they are
// managed where they act — the widget editor's own Links tab, LinksTab.vue.)
import { notify } from '~/utils/notify'
import { whenIdle } from '~/utils/idle'

const { libraryOpen, loadLibrary, libraryTab, libraryTabRequest } = useWidgetLibrary()
const { recoverOrphanWidgets } = useDashboards()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()
// A page of the app shell (/widgets) instead of a side panel — see usePanelPage.
const { page: pagePanel, columnClass: pageColumnClass } = usePanelPage()
// Two columns once the column is wide enough — page, maximized or dragged wide (usePanelWide).
const { el: panelColumn, wide: panelWide } = usePanelWide()
/** On screen: open as a side panel, or always as a page. */
const libraryOpenShown = computed(() => pagePanel || libraryOpen.value)
// Maximized: this panel's column is lifted into a fullscreen sheet over the app
// (see `.chrome-panel-expanded`). Same DOM, repositioned — never a remount.
const expanded = computed(() => !pagePanel && libraryOpen.value && isPanelExpanded('library'))
const panelInfo = usePanelInfoMenu('library')
const { loadGroupLibrary } = useGroupLibrary()
const { loadScreenLibrary } = useScreenLibrary()
const { loadWorkspaceLibrary } = useWorkspaceLibrary()
const { loadThumbnails } = useWidgetThumbnails()
const { t } = useI18n({ useScope: 'global' })

// Shared with useWidgetLibrary so `/?library=screens` can both drive and read it.
const tab = libraryTab

// Outside surfaces can request a specific tab while opening the panel.
watch(libraryTabRequest, (req) => {
  if (req) tab.value = req.tab
}, { immediate: true })
const tabItems = computed(() => [
  { value: 'on-canvas', label: t('library.tabOnCanvas'), icon: 'i-lucide-crosshair' },
  { value: 'library', label: t('library.tabLibrary'), icon: 'i-lucide-library' },
  { value: 'marketplace', label: t('marketplace.title'), icon: 'i-lucide-store' },
  { value: 'groups', label: t('library.tabGroups'), icon: 'i-lucide-group' },
  { value: 'screens', label: t('library.tabScreens'), icon: 'i-lucide-layout-dashboard' },
  { value: 'workspaces', label: t('library.tabWorkspaces'), icon: 'i-lucide-layers' }
])

// Refresh every persisted store whenever the panel is opened.
const { phase: onboardingPhase } = useOnboarding()
function onLibraryShown(v: boolean) {
  if (!v) return
  const refresh = () => {
    if (!libraryOpenShown.value) return
    // First, rescue any widget record no screen references any more, so it appears in the
    // library rather than being unreachable. Orphans arise when the layout push is lost while
    // the widget's own record lands (the two have separate durability windows), or when the
    // server-side build sweep creates a record for a widget whose box never made it. Opening
    // this panel is the natural moment: it is exactly where a user looks for a widget they
    // think they lost, and it avoids any boot-order coupling. Idempotent and non-destructive.
    void recoverOrphanWidgets()
      .then((n) => {
        if (n > 0) notify({ level: 'info', title: t('library.recoveredCount', { n }) })
      })
      .catch(() => {})
      .finally(() => { void loadLibrary() })
    void loadGroupLibrary()
    void loadScreenLibrary()
    void loadWorkspaceLibrary()
    void loadThumbnails()
  }
  // When the guided tour opens this panel it's scenery behind the robot, and this
  // refresh storm landing on top of the typewriter + panel animation is what made
  // that tour stop stutter on phones. Let the stop settle first.
  //
  // A user open waits too, for the slide to finish and the browser to go idle: the
  // stores are already current (they load at boot and follow every cross-tab change),
  // so the refresh is a safety net, and landing it in the click's own task put
  // 150-200ms of list re-rendering on the first frames of the panel opening — the
  // single largest cost of the open on a production build.
  if (onboardingPhase.value === 'tour') setTimeout(refresh, 900)
  else whenIdle(refresh, 400)
}
watch(libraryOpen, onLibraryShown)
// A page is shown from the moment it mounts: no open flag ever flips for it.
if (pagePanel) onMounted(() => onLibraryShown(true))
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="pagePanel ? 'w-full bg-transparent' : [
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      libraryOpen ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="pagePanel ? undefined : { width: libraryOpen ? widthFor('library') + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded && !pagePanel" :panel-id="'library'" />
    <UiPanelInfoMenu :panel-id="'library'" />
    <div
      class="flex flex-col"
      ref="panelColumn"
      :class="[expanded ? 'chrome-panel-expanded' : ['h-full', pageColumnClass], { 'panel-wide': panelWide, 'panel-wide--nav': panelWide && !pagePanel }]"
      :style="expanded || pagePanel ? undefined : { width: widthFor('library') + 'px' }"
    >
      <header class="chrome-panel-header">
        <UiPanelTitle icon="i-lucide-box" :title="$t('library.title')" panel-id="library" />
        <div class="flex items-center gap-1">
          <UiPanelExpandButton :panel-id="'library'" />
          <UButton
            v-if="!pagePanel"
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="$t('library.close')"
            @click="libraryOpen = false"
          />
        </div>
      </header>

      <!-- Tabs -->
      <UiPanelTabs v-model="tab" :items="tabItems" :vertical="panelWide && !pagePanel" />

      <!-- Active tab body. Each tab reads the shared stores loaded above. -->
      <div
        class="panel-page-body min-h-0 flex-1"
        :class="tab === 'marketplace' ? 'overflow-hidden' : tab === 'library' ? 'overflow-hidden p-2' : 'overflow-y-auto p-2'"
      >
        <LibraryOnCanvasTab v-if="tab === 'on-canvas'" />
        <!-- Installed apps head the Library tab: closing a widget keeps its app, and
             this is where an app on no screen can be found again. -->
        <div v-else-if="tab === 'library'" class="flex h-full min-h-0 flex-col">
          <LibraryInstalledApps />
          <div class="min-h-0 flex-1">
            <LibrarySavedTab />
          </div>
        </div>
        <!-- Mounted only while the panel is on screen: the catalogue's RPCs belong to
             an open, not to a boot that restores a closed panel's last tab. -->
        <template v-else-if="tab === 'marketplace'">
          <LibraryMarketplaceTab v-if="libraryOpenShown" />
        </template>
        <LibraryGroupsTab v-else-if="tab === 'groups'" />
        <LibraryScreensTab v-else-if="tab === 'screens'" />
        <LibraryWorkspacesTab v-else />
      </div>
    </div>
  </aside>
</template>
