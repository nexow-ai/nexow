<script setup lang="ts">
import { widgetGlyph } from '~/widgets/widgetGlyph'
// The On canvas tab of the widgets panel: every open widget, organised as a
// collapsible tree — worksheet (workspace) → screen → widgets — so a busy
// canvas stays readable. Non-active worksheets start collapsed; the worksheet
// level is skipped entirely when there's only one. Screen/worksheet headers
// are drop targets (moving a widget between screens/worksheets) and rename
// inline (hover pencil or double-click). Reads the shared stores directly;
// the parent only loads them when the panel opens.
const {
  workspaces,
  activeWorkspaceId,
  setActiveWorkspace,
  activeScreenIdFor,
  activeDashboard,
  addWidget,
  updateWidget,
  renameWorkspace,
  renameDashboard,
  highlightWidgetId,
  focusWidget,
  toggleWidgetHidden,
  moveWidgetToScreen
} = useDashboards()
const widgetInstall = useWidgetInstall()
const { isPanelExpanded, collapsePanel } = usePanelExpand()
// Save a card of what a widget shows now. Programs only; a widget whose kind isn't known
// yet (not mounted — on another screen) gets the button and the save says if it's empty.
const { saveToLibrary, savingWidgetId } = useSaveCanvasWidget()
const contentKinds = useWidgetContentKinds()
const canSave = (widgetId: string) => (contentKinds.kindOf(widgetId) ?? 'code') === 'code'
const { startDrag, endLibraryDrag, readDrop, mime } = useWidgetDnD()
const { pictureFor, isFresh } = useWidgetThumbnails()
// A widget showing a host-level embed has a BLANK sandbox — the site is painted
// over it by the host — so its capture is a white rectangle. These rows show the
// site itself instead (see LibrarySitePreview).
const { embedUrlFor } = useWidgetEmbeds()
// Widgets are phone cards at every panel width (the 9:16 card of Discover and the Store).
const { phoneGridClass } = useLibraryLayout()

interface WidgetRow {
  widgetId: string
  title: string
  hidden: boolean
}
interface ScreenSection {
  dashboardId: string
  name: string
  widgets: WidgetRow[]
}
interface WorkspaceSection {
  workspaceId: string
  name: string
  count: number
  screens: ScreenSection[]
}

// Grouped widgets are excluded — they show under the Groups tab via their
// group. Empty screens/worksheets ARE listed (count 0): they're the drop
// targets for moving a widget to another screen or worksheet.
const sections = computed<WorkspaceSection[]>(() =>
  workspaces.value.map((ws) => {
    const screens = ws.dashboards.map((d) => ({
      dashboardId: d.id,
      name: d.name,
      widgets: d.widgets
        .filter((w) => !w.groupId)
        .map((w) => ({ widgetId: w.id, title: w.title, hidden: !!w.hidden }))
    }))
    return {
      workspaceId: ws.id,
      name: ws.name,
      count: screens.reduce((n, s) => n + s.widgets.length, 0),
      screens
    }
  })
)

const totalWidgets = computed(() => sections.value.reduce((n, ws) => n + ws.count, 0))

const singleWorkspace = computed(() => workspaces.value.length <= 1)

// Collapse state, seeded once: only the active worksheet starts open. Screens
// start open — the worksheet fold is the main noise cutter.
const collapsedWorkspaces = ref(new Set(
  workspaces.value.filter((w) => w.id !== activeWorkspaceId.value).map((w) => w.id)
))
const collapsedScreens = ref(new Set<string>())

function toggleWorkspace(id: string) {
  const next = new Set(collapsedWorkspaces.value)
  if (!next.delete(id)) next.add(id)
  collapsedWorkspaces.value = next
}

function toggleScreen(id: string) {
  const next = new Set(collapsedScreens.value)
  if (!next.delete(id)) next.add(id)
  collapsedScreens.value = next
}

/** Jump to a widget, switching worksheet first when it lives on another one
 *  (focusWidget only knows screens within the active workspace). Locating a
 *  hidden widget unhides it first — there'd be nothing to highlight otherwise. */
function locate(workspaceId: string, dashboardId: string, w: WidgetRow) {
  // Behind a maximized panel the canvas is not on screen: fold the panel to show it.
  if (isPanelExpanded('library')) collapsePanel()
  if (w.hidden) toggleWidgetHidden(dashboardId, w.widgetId)
  if (workspaceId !== activeWorkspaceId.value) setActiveWorkspace(workspaceId)
  focusWidget(dashboardId, w.widgetId)
}

/** The whole card OPENS its widget — full canvas, live, with its own data — except a
 *  click on the name, which renames. Locate is the card's other button. */
const fullscreenOwner = useState<string | null>('nexow-widget-fullscreen-owner', () => null)
function onCardClick(event: MouseEvent, workspaceId: string, dashboardId: string, w: WidgetRow) {
  if ((event.target as HTMLElement | null)?.closest('[data-library-label]')) return
  openWidget(workspaceId, dashboardId, w)
}

function openWidget(workspaceId: string, dashboardId: string, w: WidgetRow) {
  locate(workspaceId, dashboardId, w)
  // Folding the panel leaves the canvas on screen; the box takes the whole of it.
  void nextTick(() => { fullscreenOwner.value = w.widgetId })
}

function createWidget() {
  addWidget(activeDashboard.value?.id)
}

// --- Inline rename of worksheet/screen names --------------------------------
// One EditableLabel per header, tracked by key so the hover pencil can start
// editing externally. Clicking a resting label toggles its section; while
// editing, clicks stay in the input.
interface EditorHandle { start: () => void; editing: boolean }
const nameEditors = new Map<string, EditorHandle>()

function setEditor(key: string, el: unknown) {
  if (el) nameEditors.set(key, el as EditorHandle)
  else nameEditors.delete(key)
}

function startRename(key: string) {
  nameEditors.get(key)?.start()
}

function onLabelClick(key: string, toggle: () => void) {
  if (!nameEditors.get(key)?.editing) toggle()
}

// --- Drop targets: move a dragged row onto a screen or worksheet header. ---
// A worksheet header routes to that worksheet's active screen. Key format:
// `ws:<workspaceId>` or the dashboard id.
const dropTarget = ref<string | null>(null)

function onHeaderDragOver(e: DragEvent, key: string) {
  if (!e.dataTransfer?.types.includes(mime)) return
  e.preventDefault()
  e.dataTransfer.dropEffect = 'move'
  dropTarget.value = key
}

function onHeaderDragLeave(key: string) {
  if (dropTarget.value === key) dropTarget.value = null
}

function onHeaderDrop(e: DragEvent, dashboardId: string) {
  dropTarget.value = null
  // The move unmounts the dragged row, so its @dragend cleanup never fires —
  // clear the drag state here or the canvas drop preview stays stuck.
  endLibraryDrag()
  const payload = readDrop(e)
  if (payload?.kind !== 'open') return
  e.preventDefault()
  moveWidgetToScreen(payload.id, dashboardId)
}

function headerDropClass(key: string): string {
  return dropTarget.value === key ? 'bg-primary/10 ring-1 ring-inset ring-primary/50' : ''
}
</script>

<template>
  <LibraryWelcomePanel
    v-if="!totalWidgets"
    icon="i-lucide-crosshair"
    title-key="library.welcome.onCanvas.title"
    body-key="library.welcome.onCanvas.body"
    action-label-key="library.welcome.onCanvas.action"
    hint-key="library.welcome.onCanvas.hint"
    @action="createWidget"
  />
  <div v-else class="flex flex-col pt-1">
    <section v-for="ws in sections" :key="ws.workspaceId">
      <div
        v-if="!singleWorkspace"
        class="group/wshead flex w-full items-center gap-1.5 rounded-md px-1.5 py-1.5 transition-colors hover:bg-elevated/60"
        :class="headerDropClass(`ws:${ws.workspaceId}`)"
        @dragover="onHeaderDragOver($event, `ws:${ws.workspaceId}`)"
        @dragleave="onHeaderDragLeave(`ws:${ws.workspaceId}`)"
        @drop="onHeaderDrop($event, activeScreenIdFor(ws.workspaceId))"
      >
        <button
          type="button"
          class="flex shrink-0 items-center gap-1.5 rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
          :aria-expanded="!collapsedWorkspaces.has(ws.workspaceId)"
          :aria-label="ws.name"
          @click="toggleWorkspace(ws.workspaceId)"
        >
          <UIcon
            :name="collapsedWorkspaces.has(ws.workspaceId) ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
            class="size-3.5 shrink-0 text-dimmed"
          />
          <UIcon name="i-lucide-layers" class="size-3.5 shrink-0 text-muted" />
        </button>
        <span
          class="min-w-0 flex-1 cursor-pointer"
          @click="onLabelClick(`ws:${ws.workspaceId}`, () => toggleWorkspace(ws.workspaceId))"
        >
          <UiEditableLabel
            :ref="(el) => setEditor(`ws:${ws.workspaceId}`, el)"
            :model-value="ws.name"
            label-class="block truncate text-xs font-semibold text-highlighted"
            input-class="w-full bg-transparent text-xs font-semibold text-highlighted outline-none"
            @update:model-value="renameWorkspace(ws.workspaceId, $event)"
          />
        </span>
        <UButton
          icon="i-lucide-pencil"
          color="neutral"
          variant="ghost"
          size="3xs"
          square
          class="shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/wshead:opacity-100 pointer-coarse:opacity-100"
          :aria-label="$t('library.renameWorksheet')"
          @click.stop="startRename(`ws:${ws.workspaceId}`)"
        />
        <UTooltip v-if="ws.workspaceId === activeWorkspaceId" :text="$t('library.activeWorksheet')">
          <span
            class="size-1.5 shrink-0 rounded-full bg-primary"
          />
        </UTooltip>
        <span class="shrink-0 text-[10px] tabular-nums text-dimmed">{{ ws.count }}</span>
      </div>

      <div v-if="singleWorkspace || !collapsedWorkspaces.has(ws.workspaceId)" :class="singleWorkspace ? '' : 'pl-2'">
        <div v-for="screen in ws.screens" :key="screen.dashboardId">
          <div
            class="group/schead flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 transition-colors hover:bg-elevated/60"
            :class="headerDropClass(screen.dashboardId)"
            @dragover="onHeaderDragOver($event, screen.dashboardId)"
            @dragleave="onHeaderDragLeave(screen.dashboardId)"
            @drop="onHeaderDrop($event, screen.dashboardId)"
          >
            <button
              type="button"
              class="flex shrink-0 items-center rounded focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
              :aria-expanded="!collapsedScreens.has(screen.dashboardId)"
              :aria-label="screen.name"
              @click="toggleScreen(screen.dashboardId)"
            >
              <UIcon
                :name="collapsedScreens.has(screen.dashboardId) ? 'i-lucide-chevron-right' : 'i-lucide-chevron-down'"
                class="size-3 shrink-0 text-dimmed"
              />
            </button>
            <span
              class="min-w-0 flex-1 cursor-pointer"
              @click="onLabelClick(screen.dashboardId, () => toggleScreen(screen.dashboardId))"
            >
              <UiEditableLabel
                :ref="(el) => setEditor(screen.dashboardId, el)"
                :model-value="screen.name"
                label-class="block truncate text-[11px] font-medium uppercase tracking-wide text-muted"
                input-class="w-full bg-transparent text-[11px] font-medium uppercase tracking-wide text-muted outline-none"
                @update:model-value="renameDashboard(screen.dashboardId, $event)"
              />
            </span>
            <UButton
              icon="i-lucide-pencil"
              color="neutral"
              variant="ghost"
              size="3xs"
              square
              class="shrink-0 opacity-0 transition-opacity focus-visible:opacity-100 group-hover/schead:opacity-100 pointer-coarse:opacity-100"
              :aria-label="$t('library.renameScreen')"
              @click.stop="startRename(screen.dashboardId)"
            />
            <span class="shrink-0 text-[10px] tabular-nums text-dimmed">{{ screen.widgets.length }}</span>
          </div>

          <div v-if="!collapsedScreens.has(screen.dashboardId)" class="pb-1 pl-2" :class="phoneGridClass">
            <LibraryRow
              v-for="w in screen.widgets"
              :key="w.widgetId"
              :title="w.title"
              layout="phone"
              :icon="widgetGlyph(w.title) ?? undefined"
              :thumbnail="embedUrlFor(w.widgetId) ? undefined : pictureFor(w.widgetId)"
              :fresh="isFresh(w.widgetId)"
              :class="w.hidden ? 'opacity-50' : ''"
              @rename="updateWidget(screen.dashboardId, w.widgetId, { title: $event })"
              @dragstart="startDrag($event, 'open', w.widgetId, w.title)"
              @dragend="endLibraryDrag"
              @mouseenter="highlightWidgetId = w.widgetId"
              @mouseleave="highlightWidgetId = null"
              @click="onCardClick($event, ws.workspaceId, screen.dashboardId, w)"
            >
              <template v-if="embedUrlFor(w.widgetId)" #thumb>
                <LibrarySiteIcon :url="embedUrlFor(w.widgetId)!" />
              </template>
              <template v-if="embedUrlFor(w.widgetId)" #preview>
                <LibrarySitePreview :url="embedUrlFor(w.widgetId)!" :title="w.title" />
              </template>
              <template #actions>
                <!-- Go to it is the card's main action (the whole card does it too);
                     install, save and hide come with the pointer. -->
                <div class="flex w-full items-center gap-0.5">
                  <UButton
                    v-if="widgetInstall.isOffered(w.widgetId)"
                    icon="i-lucide-monitor-smartphone"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    square
                    class="lib-card-secondary"
                    :aria-label="$t('widget.install.menu')"
                    @click.stop="widgetInstall.start({ widgetId: w.widgetId, title: w.title })"
                  />
                  <UButton
                    v-if="canSave(w.widgetId)"
                    icon="i-lucide-bookmark-plus"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    square
                    data-testid="save-canvas-widget"
                    :loading="savingWidgetId === w.widgetId"
                    class="lib-card-secondary"
                    :aria-label="$t('library.saveFromCanvas.action')"
                    :title="$t('library.saveFromCanvas.action')"
                    @click.stop="saveToLibrary(w.widgetId, w.title)"
                  />
                  <UButton
                    :icon="w.hidden ? 'i-lucide-eye-off' : 'i-lucide-eye'"
                    color="neutral"
                    variant="ghost"
                    size="xs"
                    square
                    :class="w.hidden ? '' : 'lib-card-secondary'"
                    :aria-label="w.hidden ? $t('library.showWidget') : $t('library.hideWidget')"
                    @click.stop="toggleWidgetHidden(screen.dashboardId, w.widgetId)"
                  />
                  <UTooltip :text="$t('library.locateWidget')">
                    <UButton
                      icon="i-lucide-locate-fixed"
                      color="neutral"
                      variant="ghost"
                      size="xs"
                      square
                      class="ml-auto"
                      :aria-label="$t('library.locateWidget')"
                      @click.stop="locate(ws.workspaceId, screen.dashboardId, w)"
                    />
                  </UTooltip>
                  <UButton
                    icon="i-lucide-maximize-2"
                    :label="$t('library.open')"
                    color="primary"
                    variant="solid"
                    size="xs"
                    class="rounded-full px-2.5"
                    :aria-label="$t('library.openWidget')"
                    data-testid="on-canvas-open"
                    @click.stop="openWidget(ws.workspaceId, screen.dashboardId, w)"
                  />
                </div>
              </template>
            </LibraryRow>
          </div>
        </div>
      </div>
    </section>
  </div>
</template>
