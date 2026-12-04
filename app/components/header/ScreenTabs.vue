<script setup lang="ts">
import { bootSplashUp, whenBootWidgetsSettled } from '~/widgets/bootGate'
import { whenFontsReady } from '~/utils/fontsReady'
import type { ContextMenuItem } from '@nuxt/ui'
import type { Dashboard } from '~/composables/widgets/useDashboards'
import { TAB_STACK_MAX, TAB_STACK_MAX_COMPACT, stackShape } from '~/collab/tabAvatars'
import { collabRosterSizes } from '~/composables/collab/useCollabSession'
import {
  trimTabName,
  useScreenTabLabels,
  useTabLabelsMenuItem
} from '~/composables/ui-chrome/useTabLabels'
import { tabIconImage } from '~/utils/ui/tabIconImage'
import { selectRenameField } from '~/composables/ui-chrome/useInlineRename'
import { useScreenPictures } from '~/composables/library/useScreenPictures'

const {
  dashboards,
  activeWorkspace,
  activeWorkspaceIndex,
  activeId,
  setActive,
  addDashboard,
  updateDashboard,
  moveDashboard,
  toggleLock,
  beginGesture,
  endGesture
} = useDashboards()

const { kbdsFor } = useShortcutConfig()
const { t } = useI18n({ useScope: 'global' })
const shareHost = useShareHost()
const { copyCanvasLink } = useCanvasLink()

// Drop targets for the canvas "drag a widget onto another screen" gesture. The
// tabs only register themselves and paint the highlight; the box's drag engine
// owns the hit-testing and the move (see useWidgetTeleport).
const teleport = useWidgetTeleport()
/** A widget is in flight: show every tab as a landing pad, not just on hover. */
const teleportArmed = computed(() => !!teleport.dragging.value)

// Responsive overflow: the composable decides which tabs fit; the hidden mirror
// below feeds it each tab's natural width. lock()/unlock() freeze that decision
// while a drag / rename / overflow popover is in flight so tabs don't reshuffle.
const {
  tabLayout,
  compact: headerCompact,
  reportChromeEls,
  reportTabWidths,
  reportTabCompactWidths,
  lock,
  unlock
} = useHeaderResponsive()

// Letter + title / title alone / letter alone / whichever fits — set from a
// tab's own right-click menu. 'auto' (the default) leaves the decision to the
// measurement below. The workspace rail carries the same menu over its own pref.
const screenTabLabels = useScreenTabLabels()
const { mode: tabLabelMode, trim: trimTabNames } = screenTabLabels

const visibleDashboards = computed(() => {
  const visible = new Set(tabLayout.value.visibleIds)
  const known = new Set([...tabLayout.value.visibleIds, ...tabLayout.value.overflowIds])
  // While the layout is frozen by an interaction lock, a just-added screen can be
  // in neither set — show it in the strip rather than nowhere, until the plan
  // reflows on unlock (which guarantees the active tab visible).
  // Pin the tab being renamed so its popover anchor stays in the strip even if
  // a reflow (e.g. resize while the menu was open) pushed it into overflow.
  return dashboards.value.filter(
    d => visible.has(d.id) || !known.has(d.id) || d.id === editingId.value
  )
})
const overflowDashboards = computed(() => {
  const set = new Set(tabLayout.value.overflowIds)
  return dashboards.value.filter(d => set.has(d.id) && d.id !== editingId.value)
})

// Drag-to-reorder screen tabs. Reordering happens live as the dragged tab
// enters another, so the row rearranges under the pointer.
const draggingId = ref<string | null>(null)

function onDragStart(id: string, e: DragEvent) {
  draggingId.value = id
  beginGesture()
  lock()
  if (e.dataTransfer) {
    e.dataTransfer.effectAllowed = 'move'
    e.dataTransfer.setData('text/plain', id)
  }
}

function onDragEnter(id: string) {
  if (draggingId.value && draggingId.value !== id) {
    moveDashboard(draggingId.value, id)
  }
}

function onDragEnd() {
  draggingId.value = null
  endGesture()
  unlock()
}

// ---- Inline rename popover (context menu → Rename, like the workspace rail) --
const editingId = ref<string | null>(null)
const editName = ref('')
const editIcon = ref('')
// Tracks whether the user has overridden the letter; until then it auto-follows
// the name's first letter — same contract as the workspace rail.
const iconTouched = ref(false)
const emojiPickerOpen = ref(false)

/** HTML maxlength is UTF-16 code units; one catalogue emoji (ZWJ / flags) can
 *  need more than the two units a typed "TR" icon uses. */
const ICON_MAX_LENGTH = 16

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase() || '?'
}

function letter(d: Dashboard): string {
  return d.icon || initial(d.name)
}

/** Tab letter / tooltip while editing reflect the in-progress draft. */
function displayLetter(d: Dashboard): string {
  if (editingId.value !== d.id) return letter(d)
  return editIcon.value || initial(editName.value)
}

function displayName(d: Dashboard): string {
  if (editingId.value !== d.id) return d.name
  const draft = editName.value.trim()
  return draft || d.name
}

function onPickIcon(value: string) {
  editIcon.value = value
  iconTouched.value = true
  emojiPickerOpen.value = false
}

/** A picture — a picked connection logo or an uploaded image — takes the letter box
 *  over: the icon is a `logo:` token or a data URL, and the typed field would happily
 *  let you edit it into nonsense. */
const editLogo = computed(() => tabIconImage(editIcon.value))

/** Hands the box back to the letter, and to following the name again. */
function clearLogo() {
  editIcon.value = initial(editName.value)
  iconTouched.value = false
}

function onEditorOpenChange(open: boolean) {
  if (!open && !emojiPickerOpen.value) cancelEdit()
}

watch(editName, (n) => {
  if (!iconTouched.value) editIcon.value = initial(n)
})

function openEditor(d: Dashboard) {
  if (d.locked) return
  setActive(d.id)
  closeTabMenu()
  editingId.value = d.id
  iconTouched.value = !!d.icon
  editName.value = d.name
  editIcon.value = d.icon || initial(d.name)
  lock()
}

function commitEdit() {
  const id = editingId.value
  if (!id) return
  updateDashboard(id, {
    name: editName.value.trim() || undefined,
    icon: iconTouched.value ? editIcon.value : undefined
  })
  cancelEdit()
}

function cancelEdit() {
  editingId.value = null
  editName.value = ''
  editIcon.value = ''
  iconTouched.value = false
  emojiPickerOpen.value = false
  unlock()
}

/** The whole name — what tooltips, aria labels and the overflow list say. */
function fullLabel(d: Dashboard): string {
  return displayName(d)
}

/** What the tab prints: the draft while editing, the saved name otherwise, cut
 *  to the chosen length when the strip is set to shorten long names. */
function tabLabel(d: Dashboard): string {
  return trimTabName(displayName(d), trimTabNames.value)
}

/** A cut name is only half the title, so it needs the tooltip the full one doesn't. */
function isTrimmed(d: Dashboard): boolean {
  return tabLabel(d) !== fullLabel(d)
}

// Non-empty screens are saved to the Library before they close. Empty screens
// skip the entry, and can close immediately without a confirmation.
const pendingRemove = ref<Dashboard | null>(null)
const { closeScreen, isScreenClosing } = useScreenClose()

function isEmptyScreen(d: Dashboard): boolean {
  return !d.widgets.length && !(d.boardElements?.length)
}

/** Inline X after the name — empty screens only, and only when close is allowed. */
function canFastClose(d: Dashboard): boolean {
  if (!isEmptyScreen(d)) return false
  if (dashboards.value.length <= 1) return false
  // A screen someone else shared with us is not ours to close.
  if (d.collabId && !d.collabOwned) return false
  return true
}

function requestRemove(d: Dashboard) {
  if (!isEmptyScreen(d)) pendingRemove.value = d
  else void closeScreen(d)
}

async function confirmRemove() {
  const dashboard = pendingRemove.value
  pendingRemove.value = null
  if (dashboard) await closeScreen(dashboard)
}

// Public-profile links (shared_screens): "Manage" only once a copy exists.
// New shares always open THE share dialog (ShareAssetModal) — marketplace +
// community — the same one widgets and workspaces use. A competing
// "Share publicly…" create door opened a different modal and made screen share
// look unlike every other kind.
const sharing = useSharedScreens()
onMounted(() => { void sharing.loadOwn() })
const shareTarget = ref<Dashboard | null>(null)

const isShared = (id: string) => !!sharing.shareFor(id)

// Live collaboration (screen_collab_sessions) — a different thing from the
// public snapshot above, and the menu keeps them apart by name: "Collaborate
// live…" invites named contacts onto an editable canvas; "Manage public link…"
// publishes a frozen copy to anyone with the URL.
const collab = useScreenCollab()
const collabTarget = ref<Dashboard | null>(null)
const collabSession = (id: string) => collab.sessionForScreen(id)
const collabWorkspace = useCollabWorkspace()
onMounted(() => { void collab.refresh() })

// Roomy header → two faces and a "+N"; compact or phone → a "👥3" chip. The
// ladder follows the header's own, so a tab never grows by more than ~48px just
// because somebody joined.
const { isPhone } = usePhoneLayout()
// Theme layout: a bottom header hangs its tabs from the bar's top edge and opens
// its popovers upward; a mirrored one runs the strip right-to-left from the logo.
const { headerBottom, headerRtl, headerMenuSide } = useChromeLayout()
const stackMode = computed<'avatars' | 'count'>(() =>
  isPhone.value || headerCompact.value ? 'count' : 'avatars'
)
const stackMax = computed(() => (headerCompact.value ? TAB_STACK_MAX_COMPACT : TAB_STACK_MAX))
// Phones always collapse to the letter/emoji. Otherwise the measured fit alone
// decides: titles stay while they fit the strip, and only a genuinely crowded
// header hides them so more screens survive before the "+N" chip. Screen COUNT
// is deliberately not a trigger — a wide window with many short names has room
// for every title, and dropping them wasted the space the header still had.
// An explicit mode beats both the measurement AND the phone rule: it is a
// deliberate choice, and a crowded strip overflows into "+N" rather than
// clipping. Stated here rather than read off `tabLayout.iconOnly` alone, because
// 'names' has to survive the phone clause below — and neither is gated on
// `measured`, so a strip persisted as icons-only never flashes its titles.
const hideTitle = computed(() => {
  if (tabLabelMode.value === 'icons') return true
  if (tabLabelMode.value === 'names' || tabLabelMode.value === 'titles') return false
  return isPhone.value || tabLayout.value.iconOnly
})

// The other half of the same choice: 'titles' is the only shape without the
// letter, and 'auto' never drops it — a tab with neither letter nor title would
// be an empty box.
const hideIcon = computed(() => tabLabelMode.value === 'titles')

// Right-click menu for a screen tab — same shape as the workspace rail:
// rename / copy link / Publish / remove (+ manage public link when one exists).
function tabMenu(d: Dashboard): ContextMenuItem[][] {
  // A screen someone else shared with us is not ours to rename, publish or
  // close. The two things a guest CAN do with it are leaving, and keeping a copy
  // of what they helped build.
  if (d.collabId && !d.collabOwned) {
    return [[
      {
        label: t('collab.guest.keepCopy'),
        icon: 'i-lucide-copy-plus',
        disabled: !d.widgets.length,
        onSelect: () => { void collabWorkspace.saveCopy(d.collabId!) }
      },
      {
        label: t('collab.guest.leave'),
        icon: 'i-lucide-log-out',
        color: 'error',
        onSelect: () => { void collabWorkspace.close(d.collabId!) }
      }
    ], [tabLabelsItem.value]]
  }

  const publiclyShared = !!sharing.shareFor(d.id)
  return [
    [
      {
        label: d.locked ? t('screens.unlock') : t('screens.lock'),
        icon: d.locked ? 'i-lucide-lock-open' : 'i-lucide-lock',
        kbds: kbdsFor('toggle-lock'),
        onSelect: () => toggleLock(d.id)
      },
      {
        // Deliberately NOT disabled for a free account: the dialog it opens
        // shows the feature and routes to the plans, and a disabled item
        // answers nothing. Only a locked screen blocks it — going live on a
        // screen nobody may edit is a contradiction.
        label: collabSession(d.id)
          ? t('collab.manageCount', { count: collabSession(d.id)?.memberCount ?? 0 })
          : t('collab.action'),
        icon: 'i-lucide-users',
        disabled: d.locked && !collabSession(d.id),
        onSelect: () => { collabTarget.value = d }
      },
      ...(publiclyShared
        ? [{
            label: t('screens.share.manage'),
            icon: 'i-lucide-globe',
            onSelect: () => { shareTarget.value = d }
          }]
        : [])
    ],
    [
      {
        label: t('screens.rename'),
        icon: 'i-lucide-pencil',
        disabled: d.locked,
        onSelect: () => openEditor(d)
      },
      {
        // `/?x=<this tab>&y=<workspace>` — the link the address bar already
        // carries, surfaced where the screen is.
        label: t('common.copyLink'),
        icon: 'i-lucide-link-2',
        onSelect: () => {
          void copyCanvasLink(
            activeWorkspaceIndex.value + 1,
            dashboards.value.findIndex((s) => s.id === d.id) + 1
          )
        }
      },
      {
        // Same ShareAssetModal widgets and workspaces open — marketplace shelf
        // and/or community feed — from the tab the screen lives on.
        label: t('common.publish'),
        icon: 'i-lucide-share-2',
        disabled: !d.widgets.length,
        onSelect: () => { void shareHost.shareLiveScreen(d) }
      },
      {
        label: t('screens.close', { name: d.name }),
        icon: 'i-lucide-x',
        color: 'error',
        // The last remaining screen can't be removed.
        disabled: dashboards.value.length <= 1,
        onSelect: () => requestRemove(d)
      }
    ],
    [tabLabelsItem.value]
  ]
}

// How every tab in the strip renders itself — a flyout of exclusive choices,
// not a per-screen setting, so it sits in its own group below the actions that
// DO belong to the screen you right-clicked.
const tabLabelsItem = useTabLabelsMenuItem(screenTabLabels)

const {
  openKey: tabOpenKey,
  x: tabMenuX,
  y: tabMenuY,
  show: showTabMenu,
  close: closeTabMenu
} = useOverlayContextMenu()

const openTabId = computed(() => {
  const key = tabOpenKey.value
  return key?.startsWith('tab:') ? key.slice(4) : null
})

const tabMenuOpen = computed(() => openTabId.value !== null)

const tabMenuItems = computed<ContextMenuItem[][]>(() => {
  const id = openTabId.value
  if (!id) return []
  const d = dashboards.value.find((x) => x.id === id)
  return d ? tabMenu(d) : []
})

function onTabContextMenu(e: MouseEvent, d: Dashboard) {
  showTabMenu(`tab:${d.id}`, e.clientX, e.clientY)
}

// Touch has no right-click, and this menu is the only way to rename, LOCK or
// close a screen — so on a phone the whole screen menu was unreachable. A long
// press opens the same one (see useLongPress); the tab's own tap and the
// drag-to-reorder both still win, since either moves or ends the press.
const pressedTab = ref<Dashboard | null>(null)
const tabLongPress = useLongPress((x, y) => {
  const d = pressedTab.value
  if (d) showTabMenu(`tab:${d.id}`, x, y)
})

function onTabPointerDown(e: PointerEvent, d: Dashboard) {
  pressedTab.value = d
  tabLongPress.start(e)
}

// "+N" overflow popover — freezes the layout while open (so widening the window
// can't dissolve the chip under the pointer).
const overflowOpen = ref(false)
watch(overflowOpen, open => (open ? lock() : unlock()))

// ---- Hover preview --------------------------------------------------------------------
// Resting on another screen's tab shows that screen's picture (its background shot, see
// useScreenPictures), so you know where a click takes you. Never on the screen you are on,
// never for a screen with no picture yet, and never while the strip is busy with something
// else — a drag (tab reorder or a widget teleport), a menu, a rename, the overflow list.
// Touch never opens it (a hover card ignores touch pointers).
const { pictureForScreen, isScreenOutdated } = useScreenPictures()
const previewId = ref<string | null>(null)
const previewSuppressed = computed(() =>
  !!draggingId.value || teleportArmed.value || tabMenuOpen.value || !!editingId.value || overflowOpen.value
)
function previewable(d: Dashboard): boolean {
  return d.id !== activeId.value && !previewSuppressed.value && !!pictureForScreen(d.id)
}
function onPreview(id: string, open: boolean) {
  if (open) previewId.value = id
  else if (previewId.value === id) previewId.value = null
}
watch(previewSuppressed, (suppressed) => { if (suppressed) previewId.value = null })

function activateOverflow(d: Dashboard) {
  setActive(d.id)
  overflowOpen.value = false
}

// Dragging a widget onto the "more" chip springs the list open, and its rows are
// teleport zones like the tabs — so a collapsed screen is still a drop target.
// Pointer capture means no hover reaches the chip; the teleport's pointer is
// rect-tested instead. The list closes again once the pointer leaves both, or
// the drag ends.
const overflowChipEl = ref<HTMLElement | null>(null)
const overflowListEl = ref<HTMLElement | null>(null)
let springOpened = false

function near(el: HTMLElement | null, p: { x: number; y: number }, pad = 12): boolean {
  if (!el) return false
  const r = el.getBoundingClientRect()
  return p.x >= r.left - pad && p.x <= r.right + pad && p.y >= r.top - pad && p.y <= r.bottom + pad
}

watch(teleport.pointer, (p) => {
  if (!p || !tabLayout.value.showOverflow) return
  if (near(overflowChipEl.value, p)) {
    if (!overflowOpen.value) {
      overflowOpen.value = true
      springOpened = true
    }
  } else if (springOpened && !near(overflowListEl.value, p)) {
    overflowOpen.value = false
    springOpened = false
  }
})
watch(teleportArmed, (armed) => {
  if (armed || !springOpened) return
  overflowOpen.value = false
  springOpened = false
})

// --- Width measurement -----------------------------------------------------
// The nav is reported so the composable can measure the surrounding chrome; the
// hidden mirror renders every tab at its natural width so overflowed tabs (absent
// from the live row) still have a known width.
const navEl = ref<HTMLElement | null>(null)
const mirrorEl = ref<HTMLElement | null>(null)
const mirrorCompactEl = ref<HTMLElement | null>(null)

function widthsFrom(el: HTMLElement | null): Map<string, number> {
  const map = new Map<string, number>()
  if (!el) return map
  for (const child of Array.from(el.children) as HTMLElement[]) {
    const id = child.dataset.id
    if (id) map.set(id, Math.ceil(child.getBoundingClientRect().width))
  }
  return map
}

function measureTabs() {
  if (import.meta.client && !tabsBootDone) return
  const el = mirrorEl.value
  if (!el) return
  reportTabWidths(widthsFrom(el))
  reportTabCompactWidths(widthsFrom(mirrorCompactEl.value))
}

// The first measure waits for the boot splash to leave: a rect read per tab while the
// workspace is still mounting forces a layout of the whole half-built document each
// time, and the tab fit is not needed until the header can be seen.
let tabsBootDone = !import.meta.client || !bootSplashUp()
onMounted(() => {
  reportChromeEls({ tabsNav: navEl.value })
  const first = () => {
    tabsBootDone = true
    measureTabs()
    void whenFontsReady().then(measureTabs)
  }
  if (tabsBootDone) first()
  else void whenBootWidgetsSettled().then(first)
})

// Re-measure when a screen is added/removed or renamed.
//
// Deliberately a coarse SIGNATURE of what changes a mirror tab's natural width — id,
// name, icon, lock, and whether it is empty enough to show the inline close — and NOT
// a deep watch over `dashboards`. That tree carries every widget's live geometry, so a
// deep watch fired on every frame of every widget drag and resize, and each firing ran
// a getBoundingClientRect() per tab: a forced synchronous layout, per frame, for the
// whole duration of a gesture that has nothing to do with the tab strip. (The same
// reasoning the collab roster below already applies to presence churn.)
const tabShape = computed(() =>
  dashboards.value
    .map(d => `${d.id}\u0000${d.name}\u0000${d.icon ?? ''}\u0000${d.locked ? 1 : 0}\u0000${isEmptyScreen(d) ? 1 : 0}`)
    .join('\u0001')
)
watch(tabShape, () => nextTick(measureTabs))
// A (un)share adds/removes the globe, which changes a tab's natural width.
watch(sharing.shares, () => nextTick(measureTabs))
// The name-only mode drops the letter from the mirror too, and shortening cuts
// its text, so the natural widths the fit runs on have to be taken again.
watch([tabLabelMode, trimTabNames], () => nextTick(measureTabs))
// A join or a leave changes the avatar stack's width. Deliberately watching the
// COARSE signature (screen:count) and not the rosters: presence churns at cursor
// cadence, and re-measuring every tab behind every peer's mouse movement would
// run N getBoundingClientRect() calls per frame.
const collabStackShape = computed(() => {
  const sizes = collabRosterSizes().value
  return stackShape(
    collab.liveOwned.value
      .filter((s) => s.dashboardId)
      .map((s) => ({ screenId: s.dashboardId!, count: sizes[s.id] ?? 0 }))
  )
})
watch(collabStackShape, () => nextTick(measureTabs))
watch([editName, editIcon], () => {
  if (editingId.value) nextTick(measureTabs)
})

onBeforeUnmount(() => {
  if (overflowOpen.value) unlock()
  if (editingId.value) unlock()
})
</script>

<template>
  <nav
    ref="navEl"
    class="relative flex min-w-0 flex-1 gap-1 self-stretch overflow-visible transition-[opacity] duration-200 ease-out"
    :class="[headerBottom ? 'items-start' : 'items-end', headerRtl ? 'flex-row-reverse' : '']"
  >
    <template v-for="d in visibleDashboards" :key="d.id">
      <UPopover
        v-if="editingId === d.id"
        :open="true"
        :content="{ side: headerMenuSide, align: 'start', onOpenAutoFocus: selectRenameField }"
        @update:open="onEditorOpenChange"
      >
        <div
          class="chrome-tab-screen min-w-0 shrink cursor-default text-sm"
          :class="[
            hideTitle ? 'px-1.5' : 'px-2.5',
            d.id === activeId ? 'chrome-tab-screen--active' : 'text-muted hover:text-default',
            draggingId === d.id ? 'opacity-50' : ''
          ]"
        >
          <div class="flex min-w-0 cursor-pointer items-center gap-1" @click="setActive(d.id)">
            <span
              v-if="!hideIcon"
              class="flex size-5 shrink-0 items-center justify-center text-xs font-semibold uppercase leading-none"
            >
              <UiTabIcon :value="displayLetter(d)" />
            </span>
            <span
              v-if="!hideTitle"
              class="block min-w-0 truncate text-xs font-medium text-highlighted"
            >{{ tabLabel(d) }}</span>
          </div>
        </div>

        <template #content>
          <div class="flex items-center gap-1.5 p-1.5">
            <!-- Letter box: typed 1–2 char icon, plus the chat emoji catalogue.
                 Same control as the workspace rail — the pick lands on the
                 one-letter title, not inside the name. -->
            <div
              class="flex h-8 w-14 shrink-0 items-stretch overflow-hidden rounded-md border border-default bg-default focus-within:border-primary"
            >
              <button
                v-if="editLogo"
                type="button"
                class="flex min-w-0 flex-1 items-center justify-center p-1"
                :aria-label="t('screens.clearLogo')"
                @click="clearLogo"
              >
                <img :src="editLogo" alt="" class="size-full rounded-full object-cover">
              </button>
              <input
                v-else
                v-model="editIcon"
                :maxlength="ICON_MAX_LENGTH"
                :aria-label="t('screens.iconLabel')"
                class="min-w-0 flex-1 bg-transparent text-center text-sm font-semibold uppercase outline-none"
                @input="iconTouched = true"
              >
              <AccountMessagesEmojiPicker
                v-model:open="emojiPickerOpen"
                :stickers="false"
                logos="icon"
                :side="headerMenuSide"
                align="start"
                @select="onPickIcon"
              >
                <button
                  type="button"
                  class="flex w-4 shrink-0 items-center justify-center self-stretch text-muted transition-colors hover:bg-elevated hover:text-primary"
                  :aria-label="t('screens.pickEmoji')"
                >
                  <UIcon name="i-lucide-smile-plus" class="size-3" />
                </button>
              </AccountMessagesEmojiPicker>
              <UiTabIconUpload
                :label="t('screens.uploadImage')"
                :failed-label="t('screens.uploadImageFailed')"
                @pick="onPickIcon"
              />
            </div>
            <UInput
              v-model="editName"
              data-rename-field
              size="sm"
              :placeholder="t('screens.namePlaceholder')"
              @keydown.enter="commitEdit"
              @keydown.escape="cancelEdit"
            />
            <UButton
              icon="i-lucide-check"
              color="primary"
              size="sm"
              square
              :aria-label="t('screens.renameConfirm')"
              @click="commitEdit"
            />
          </div>
        </template>
      </UPopover>

      <div
        v-else
        :ref="d.locked ? undefined : teleport.zoneRef('screen', d.id)"
        draggable="true"
        class="no-callout chrome-tab-screen min-w-0 shrink select-none text-sm transition-colors"
        :class="[
          hideTitle ? 'px-1.5' : 'px-2.5',
          d.id === activeId ? 'chrome-tab-screen--active' : 'text-muted hover:text-default',
          draggingId === d.id ? 'opacity-50' : '',
          isScreenClosing(d.id) ? 'screen-tab--closing' : '',
          teleport.isOver('screen', d.id)
            ? 'screen-tab--drop-active'
            : teleportArmed && d.id !== activeId && !d.locked
              ? 'screen-tab--drop-armed'
              : '',
          'cursor-grab active:cursor-grabbing'
        ]"
        @contextmenu.prevent.stop="onTabContextMenu($event, d)"
        @pointerdown="onTabPointerDown($event, d)"
        @dragstart="onDragStart(d.id, $event)"
        @dragenter.prevent="onDragEnter(d.id)"
        @dragover.prevent
        @dragend="onDragEnd"
      >
        <!-- The hover preview anchors on the click area, not the tab itself: the tab
             carries the teleport zone and the native drag, and a hover card's trigger
             handlers belong on neither. `as-child`, so it adds no DOM (the mirror
             below stays width-identical). -->
        <UPopover
          mode="hover"
          :open="previewId === d.id && previewable(d)"
          :open-delay="450"
          :close-delay="80"
          :content="{ side: headerMenuSide, align: 'start', sideOffset: 6 }"
          :ui="{ content: 'w-64 p-0 overflow-hidden' }"
          @update:open="(open: boolean) => onPreview(d.id, open)"
        >
          <div
            class="flex min-w-0 cursor-pointer items-center gap-1"
            :aria-label="hideTitle || isTrimmed(d) ? fullLabel(d) : undefined"
            @click="setActive(d.id)"
            @dblclick.stop="!d.locked && openEditor(d)"
          >
            <UTooltip v-if="isShared(d.id)" :text="t('screens.share.liveBadge')">
              <UIcon
                name="i-lucide-globe"
                class="size-3 shrink-0 text-primary"
              />
            </UTooltip>
            <UTooltip v-if="!hideIcon" :text="fullLabel(d)" :disabled="!hideTitle || previewable(d)">
              <span class="flex size-5 shrink-0 items-center justify-center text-xs font-semibold uppercase leading-none">
                <UiTabIcon :value="displayLetter(d)" />
              </span>
            </UTooltip>
            <!-- Layout-neutral (the tooltip renders as its child), so the mirror
                 below stays width-identical without one. -->
            <UTooltip v-if="!hideTitle" :text="fullLabel(d)" :disabled="!isTrimmed(d) || previewable(d)">
              <span
                class="block min-w-0 truncate text-xs font-medium text-highlighted"
              >{{ tabLabel(d) }}</span>
            </UTooltip>
            <button
              v-if="canFastClose(d)"
              type="button"
              class="screen-tab-fast-close"
              :aria-label="t('screens.close', { name: d.name })"
              @pointerdown.stop
              @click.stop="requestRemove(d)"
            >
              <UIcon name="i-lucide-x" class="size-2.5" />
            </button>
            <!-- Trailing, so a joiner never shifts the screen name sideways. -->
            <CollabTabRoster
              v-if="collabSession(d.id)"
              :session-id="collabSession(d.id)!.id"
              :max="stackMax"
              :mode="stackMode"
            />
          </div>
          <template #content>
            <div data-testid="screen-tab-preview">
              <div class="relative aspect-[16/10] overflow-hidden bg-elevated">
                <img :src="pictureForScreen(d.id)" alt="" aria-hidden="true" class="phone-backdrop absolute inset-0 size-full object-cover" draggable="false">
                <img :src="pictureForScreen(d.id)" :alt="d.name" class="absolute inset-0 size-full object-contain object-top" draggable="false">
              </div>
              <div class="flex items-center gap-2 border-t border-default px-2 py-1.5">
                <span class="min-w-0 truncate text-xs font-medium text-highlighted">{{ d.name }}</span>
                <span class="ml-auto shrink-0 text-[10px] text-dimmed">
                  {{ t('library.screens.widgetCount', { n: d.widgets.length }, d.widgets.length) }}
                </span>
              </div>
              <p
                v-if="isScreenOutdated(d)"
                class="flex items-center gap-1.5 px-2 pb-1.5 text-[10px] text-warning"
                data-testid="screen-tab-preview-outdated"
              >
                <span class="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" />
                {{ t('library.screens.outdated') }}
              </p>
            </div>
          </template>
        </UPopover>
      </div>
    </template>

    <!-- "+N" overflow: the screens with no room, behind a popover. -->
    <UPopover
      v-if="tabLayout.showOverflow"
      v-model:open="overflowOpen"
      :content="{ side: headerMenuSide, align: 'start' }"
    >
      <UTooltip :text="t('screens.moreScreens', { count: overflowDashboards.length })" :disabled="overflowOpen">
        <button
          ref="overflowChipEl"
          type="button"
          class="chrome-tab-screen flex shrink-0 items-center gap-0.5 px-1.5 text-xs font-medium tabular-nums transition-colors"
          :class="[
            overflowOpen ? 'bg-elevated text-highlighted' : 'text-muted hover:text-default',
            teleportArmed && !overflowOpen ? 'screen-tab--drop-armed' : ''
          ]"
          :aria-label="t('screens.moreScreens', { count: overflowDashboards.length })"
        >
          {{ overflowDashboards.length }}
          <UIcon
            name="i-lucide-chevron-down"
            class="size-3.5 transition-transform duration-150"
            :class="overflowOpen ? 'rotate-180' : ''"
          />
        </button>
      </UTooltip>

      <template #content>
        <div ref="overflowListEl" class="flex max-h-80 w-56 flex-col gap-0.5 overflow-y-auto p-1">
          <div
            v-for="d in overflowDashboards"
            :key="d.id"
            :ref="d.locked ? undefined : teleport.zoneRef('screen', d.id)"
            class="no-callout flex select-none items-center gap-1 rounded-md px-1.5 py-1 text-sm transition-colors"
            :class="[
              d.id === activeId ? 'bg-elevated text-highlighted' : 'text-default hover:bg-elevated',
              isScreenClosing(d.id) ? 'screen-tab--closing' : '',
              teleport.isOver('screen', d.id)
                ? 'screen-tab--drop-active'
                : teleportArmed && d.id !== activeId && !d.locked
                  ? 'screen-tab--drop-armed'
                  : ''
            ]"
            @contextmenu.prevent.stop="onTabContextMenu($event, d)"
            @pointerdown="onTabPointerDown($event, d)"
          >
            <button
              type="button"
              class="flex min-w-0 flex-1 items-center gap-2 text-left"
              @click="activateOverflow(d)"
            >
              <UIcon v-if="d.locked" name="i-lucide-lock" class="size-3.5 shrink-0 text-muted" />
              <UTooltip v-if="isShared(d.id)" :text="t('screens.share.liveBadge')">
                <UIcon
                  name="i-lucide-globe"
                  class="size-3.5 shrink-0 text-primary"
                />
              </UTooltip>
              <span class="flex size-6 shrink-0 items-center justify-center rounded-md bg-elevated text-[11px] font-semibold uppercase">
                <UiTabIcon :value="letter(d)" />
              </span>
              <!-- An overflowed live screen must still advertise that people are
                   on it — otherwise the one signal telling you where the action is
                   disappears exactly when the header is crowded. -->
              <CollabTabRoster
                v-if="collabSession(d.id)"
                :session-id="collabSession(d.id)!.id"
                :max="2"
              />
              <span class="min-w-0 flex-1 truncate">{{ d.name }}</span>
            </button>
            <button
              v-if="canFastClose(d)"
              type="button"
              class="screen-tab-fast-close"
              :aria-label="t('screens.close', { name: d.name })"
              @pointerdown.stop
              @click.stop="requestRemove(d)"
            >
              <UIcon name="i-lucide-x" class="size-2.5" />
            </button>
          </div>
        </div>
      </template>
    </UPopover>

    <UiContextMenu
      :open="tabMenuOpen"
      :x="tabMenuX"
      :y="tabMenuY"
      :items="tabMenuItems"
      @close="closeTabMenu"
    />

    <UTooltip :text="$t('screens.addScreen')" :kbds="kbdsFor('add-screen')">
      <button
        type="button"
        class="chrome-tab-screen flex w-6 shrink-0 items-center justify-center border border-dashed border-default text-muted transition-colors hover:bg-elevated hover:text-default"
        :aria-label="$t('screens.addScreen')"
        @click="addDashboard()"
      >
        <UIcon name="i-lucide-plus" class="size-3.5" />
      </button>
    </UTooltip>

    <!-- Hidden mirrors: every tab at natural width (title + letter) and at
         icon-only width, so the fit can hide names before overflowing. Same box as
         the live .chrome-tab-screen: padding only, NO border (the live tab lost its
         border in July; a leftover one here budgeted 2px of nothing per tab). -->
    <div
      ref="mirrorEl"
      aria-hidden="true"
      class="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap"
    >
      <div
        v-for="d in dashboards"
        :key="d.id"
        :data-id="d.id"
        class="flex shrink-0 items-center px-2.5 text-sm"
      >
        <div class="flex items-center gap-1 py-0.5">
          <UIcon v-if="isShared(d.id)" name="i-lucide-globe" class="size-3 shrink-0" />
          <!-- Mirrors the live row's letter, including its absence in the
               name-only mode — otherwise the fit would budget ~24px per tab
               that nothing occupies. -->
          <span
            v-if="!hideIcon"
            class="flex size-5 shrink-0 items-center justify-center text-xs font-semibold uppercase leading-none"
          >
            <UiTabIcon :value="displayLetter(d)" />
          </span>
          <span class="text-xs font-medium">{{ tabLabel(d) }}</span>
          <span v-if="canFastClose(d)" class="screen-tab-fast-close" aria-hidden="true">
            <UIcon name="i-lucide-x" class="size-2.5" />
          </span>
          <!-- Byte-for-byte the same box as the live row, minus the tooltips and
               chips (nothing inside an aria-hidden row should own a hover or an
               aria node). A test asserts the two widths match. -->
          <CollabTabRoster
            v-if="collabSession(d.id)"
            :session-id="collabSession(d.id)!.id"
            :max="stackMax"
            :mode="stackMode"
            mirror
          />
        </div>
      </div>
    </div>
    <div
      ref="mirrorCompactEl"
      aria-hidden="true"
      class="pointer-events-none invisible absolute left-0 top-0 flex items-center gap-1 whitespace-nowrap"
    >
      <div
        v-for="d in dashboards"
        :key="`c-${d.id}`"
        :data-id="d.id"
        class="flex shrink-0 items-center px-1.5 text-sm"
      >
        <div class="flex items-center gap-1 py-0.5">
          <UIcon v-if="isShared(d.id)" name="i-lucide-globe" class="size-3 shrink-0" />
          <span class="flex size-5 shrink-0 items-center justify-center text-xs font-semibold uppercase leading-none">
            <UiTabIcon :value="displayLetter(d)" />
          </span>
          <span v-if="canFastClose(d)" class="screen-tab-fast-close" aria-hidden="true">
            <UIcon name="i-lucide-x" class="size-2.5" />
          </span>
          <CollabTabRoster
            v-if="collabSession(d.id)"
            :session-id="collabSession(d.id)!.id"
            :max="stackMax"
            :mode="stackMode"
            mirror
          />
        </div>
      </div>
    </div>

    <!-- Confirm before closing a screen that still holds content. -->
    <UiConfirmModal
      :open="!!pendingRemove"
      :title="$t('screens.closeTitle')"
      :description="pendingRemove
        ? $t('screens.closeDescription', { name: pendingRemove.name, count: pendingRemove.widgets.length })
        : ''"
      :confirm-label="$t('screens.closeConfirm')"
      @update:open="(v) => { if (!v) pendingRemove = null }"
      @confirm="confirmRemove"
    />

    <!-- Manage an existing public-profile copy only. New shares go through
         MarketplaceShareHost → ShareAssetModal (marketplace + community). -->
    <ShareScreenModal
      v-if="shareTarget"
      :open="!!shareTarget"
      :dashboard="shareTarget"
      @update:open="(v: boolean) => { if (!v) shareTarget = null }"
    />

    <!-- Live collaboration: named contacts on an editable canvas. The sibling of
         the dialog above, and the reason both menu items spell out what kind of
         sharing they mean. -->
    <CollabInviteModal
      v-if="collabTarget"
      :open="!!collabTarget"
      :dashboard="collabTarget"
      :workspace-id="activeWorkspace.id"
      @update:open="(v: boolean) => { if (!v) collabTarget = null }"
    />
  </nav>
</template>

<style scoped>
/* A widget is being dragged: every other screen offers itself as a landing pad.
   Drawn with an inset ring rather than a border — the tabs have no border of
   their own, and adding one would resize them mid-drag. */
.screen-tab--drop-armed {
  background: color-mix(in oklch, var(--ui-primary) 10%, transparent);
  box-shadow: inset 0 0 0 1px color-mix(in oklch, var(--ui-primary) 45%, transparent);
}

/* …and the one under the pointer commits to it. */
.screen-tab--drop-active {
  background: color-mix(in oklch, var(--ui-primary) 24%, transparent);
  color: var(--ui-text-highlighted);
  animation: screen-tab-drop-pulse 1.1s ease-in-out infinite;
}

.screen-tab-fast-close {
  display: inline-flex;
  width: 0.875rem;
  height: 0.875rem;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  margin: 0;
  padding: 0;
  border: 0;
  border-radius: 9999px;
  background: transparent;
  color: var(--ui-text-dimmed);
  cursor: pointer;
  transition: background 150ms ease, color 150ms ease;
}

.screen-tab-fast-close:hover {
  background: color-mix(in oklch, var(--ui-text-dimmed) 22%, transparent);
  color: var(--ui-text-highlighted);
}

.screen-tab--closing {
  pointer-events: none;
  animation: screen-tab-close 0.18s cubic-bezier(0.4, 0, 1, 1) both;
}

@keyframes screen-tab-close {
  to {
    opacity: 0;
    transform: translateY(6px) scale(0.88);
    filter: blur(2px);
  }
}

@keyframes screen-tab-drop-pulse {
  0%,
  100% {
    box-shadow: inset 0 0 0 2px color-mix(in oklch, var(--ui-primary) 80%, transparent);
  }
  50% {
    box-shadow: inset 0 0 0 2px color-mix(in oklch, var(--ui-primary) 35%, transparent);
  }
}

@media (prefers-reduced-motion: reduce) {
  .screen-tab--closing {
    animation: none;
  }

  .screen-tab--drop-active {
    animation: none;
  }
}
</style>
