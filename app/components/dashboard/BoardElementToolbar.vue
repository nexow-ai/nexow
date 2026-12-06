<script setup lang="ts">
// The floating style toolbar of one selected board element (BoardElementBox). Every
// control writes through useDashboards, so it persists / syncs / undoes with the layout;
// the two that need the box's own media state (play, replace) are reported up.
import type { BoardElement } from '~/utils/dashboard/boardElement'
import {
  BOARD_ELEMENT_DIRS,
  BOARD_FONT_SIZES,
  BOARD_HEADS,
  BOARD_NOTE_COLORS,
  BOARD_PALETTE,
  BOARD_ROUTES,
  BOARD_THICKNESS,
  isBoardLinearKind,
  isBoardMediaKind,
  isBoardShapeKind,
  safeLinkHref
} from '~/utils/dashboard/boardElement'
import { DEFAULT_ROUTE } from '~/utils/dashboard/connectorPath'

const props = defineProps<{
  element: BoardElement
  dashboardId: string
  /** The element's box in canvas px (where the toolbar hangs from). */
  box: { x: number; y: number }
  /** The element's turn, undone on the toolbar so it reads level. */
  rotation: number
  /** A line bound to its boxes (routed), not a free one. */
  bound: boolean
  videoPlaying: boolean
  mediaUploading: boolean
}>()

const emit = defineEmits<{ toggleVideo: []; replaceMedia: [] }>()

const { t } = useI18n({ useScope: 'global' })
const canvas = useCanvasContext()
const { updateBoardElement, removeBoardElement, reorderBoardElements } = useDashboards()
const { resolveSite } = useSitePreview()

const isMedia = computed(() => isBoardMediaKind(props.element.kind))
const isShape = computed(() => isBoardShapeKind(props.element.kind))
const isLinear = computed(() => isBoardLinearKind(props.element.kind))
const isDraw = computed(() => props.element.kind === 'draw')

function patch(p: Partial<Omit<BoardElement, 'id' | 'kind'>>, withSnapshot = true) {
  updateBoardElement(props.dashboardId, props.element.id, p, { withSnapshot })
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.min(Math.max(v, lo), hi)
}

function stepFontSize(delta: number) {
  patch({ fontSize: clamp((props.element.fontSize ?? 16) + delta * BOARD_FONT_SIZES.step, BOARD_FONT_SIZES.min, BOARD_FONT_SIZES.max) })
}
function stepThickness(delta: number) {
  patch({ thickness: clamp((props.element.thickness ?? 2) + delta * BOARD_THICKNESS.step, BOARD_THICKNESS.min, BOARD_THICKNESS.max) })
}
function rotateDir() {
  const dir = props.element.dir ?? 'h'
  patch({ dir: BOARD_ELEMENT_DIRS[(BOARD_ELEMENT_DIRS.indexOf(dir) + 1) % BOARD_ELEMENT_DIRS.length] })
}
const ROUTE_ICONS = { straight: 'i-lucide-slash', elbow: 'i-lucide-corner-down-right', curve: 'i-lucide-spline' } as const
function cycleRoute() {
  const route = props.element.route ?? DEFAULT_ROUTE
  patch({ route: BOARD_ROUTES[(BOARD_ROUTES.indexOf(route) + 1) % BOARD_ROUTES.length] })
}
function cycleHead() {
  const head = props.element.head ?? (props.element.kind === 'arrow' ? 'end' : 'none')
  patch({ head: BOARD_HEADS[(BOARD_HEADS.indexOf(head) + 1) % BOARD_HEADS.length] })
}
function setLinkUrl(e: Event) {
  const v = (e.target as HTMLInputElement).value.trim()
  if (v === (props.element.src ?? '')) return
  patch({ src: v })
  // A blank card takes the page's own title and summary, so it reads (and the copilot
  // sees it) as more than a URL. Never over what someone wrote.
  const url = safeLinkHref(v)
  if (url && !(props.element.content ?? '').trim()) {
    void resolveSite(url).then((s) => {
      const text = [s?.title, s?.description].filter(Boolean).join('\n').slice(0, 600)
      if (text && !(props.element.content ?? '').trim() && props.element.src === v) patch({ content: text }, false)
    })
  }
}
const swatches = computed(() => (props.element.kind === 'note' ? BOARD_NOTE_COLORS : BOARD_PALETTE))

// The toolbar keeps its size on screen whatever the zoom (unreadable at 10% otherwise),
// and hangs from the element's right edge when it would run off the visible canvas.
const TOOLBAR_W = 460
const toolbarFlip = computed(() => {
  const v = canvas.view.value
  return !!v.w && props.box.x + TOOLBAR_W / (canvas.zoom.value || 1) > v.x + v.w
})
const toolbarScale = computed(() => {
  const z = canvas.zoom.value || 1
  // A turned element's toolbar is turned back, so it always reads level.
  const parts = [props.rotation ? `rotate(${-props.rotation}deg)` : '', z === 1 ? '' : `scale(${1 / z})`].filter(Boolean)
  return parts.length ? { transform: parts.join(' '), transformOrigin: `${props.box.y < 48 ? 'top' : 'bottom'} ${toolbarFlip.value ? 'right' : 'left'}` } : undefined
})
</script>

<template>
  <div
    data-board-tool
    class="pointer-events-auto absolute z-10 flex items-center gap-0.5 rounded-lg border border-default bg-elevated/90 px-1 py-0.5 shadow-sm backdrop-blur"
    :class="[box.y < 48 ? 'top-full mt-1' : 'bottom-full mb-1', toolbarFlip ? 'right-0' : 'left-0']"
    :style="toolbarScale"
    @pointerdown.stop
    @click.stop
    @dblclick.stop
  >
    <template v-if="element.locked">
      <UTooltip :text="t('widget.board.unlock')">
        <UButton
          icon="i-lucide-lock-open"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="t('widget.board.unlock')"
          @click="patch({ locked: false })"
        />
      </UTooltip>
    </template>
    <template v-else>
      <template v-if="!isMedia">
        <UTooltip :text="t('widget.board.smaller')">
          <UButton icon="i-lucide-a-arrow-down" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.smaller')" @click="stepFontSize(-1)" />
        </UTooltip>
        <UTooltip :text="t('widget.board.bigger')">
          <UButton icon="i-lucide-a-arrow-up" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.bigger')" @click="stepFontSize(1)" />
        </UTooltip>
        <UTooltip v-if="isShape" :text="t('widget.board.fill')">
          <UButton icon="i-lucide-paint-bucket" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.fill')" @click="patch({ filled: !element.filled })" />
        </UTooltip>
        <UTooltip v-if="isLinear && !bound" :text="t('widget.board.rotate')">
          <UButton icon="i-lucide-rotate-cw" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.rotate')" @click="rotateDir()" />
        </UTooltip>
        <UTooltip v-if="bound" :text="t('widget.board.route')">
          <UButton :icon="ROUTE_ICONS[element.route ?? DEFAULT_ROUTE]" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.route')" @click="cycleRoute()" />
        </UTooltip>
        <UTooltip v-if="isLinear" :text="t('widget.board.head')">
          <UButton icon="i-lucide-arrow-right-left" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.head')" @click="cycleHead()" />
        </UTooltip>
        <input
          v-if="element.kind === 'link'"
          type="url"
          inputmode="url"
          :value="element.src ?? ''"
          :placeholder="t('widget.board.linkUrl')"
          :aria-label="t('widget.board.linkUrl')"
          class="h-6 w-44 rounded border border-default bg-default px-1.5 text-xs outline-none focus:border-primary"
          @keydown.enter="($event.target as HTMLInputElement).blur()"
          @keydown.stop
          @change="setLinkUrl"
        >
        <template v-if="isShape || isLinear || isDraw">
          <UTooltip :text="t('widget.board.thinner')">
            <UButton icon="i-lucide-minus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thinner')" @click="stepThickness(-1)" />
          </UTooltip>
          <UTooltip :text="t('widget.board.thicker')">
            <UButton icon="i-lucide-plus" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.thicker')" @click="stepThickness(1)" />
          </UTooltip>
        </template>
        <span class="mx-0.5 h-4 w-px bg-default" />
        <button
          v-for="c in swatches"
          :key="c || 'theme'"
          type="button"
          class="size-3.5 shrink-0 rounded-full border border-default"
          :style="{ background: c || 'var(--ui-text, #334155)' }"
          :aria-label="t('widget.board.color')"
          @click="patch({ color: c })"
        />
        <span class="mx-0.5 h-4 w-px bg-default" />
      </template>
      <UTooltip
        v-if="element.kind === 'video' && !!(element.src ?? '').trim()"
        :text="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
      >
        <UButton
          :icon="videoPlaying ? 'i-lucide-pause' : 'i-lucide-play'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="videoPlaying ? t('widget.board.pauseVideo') : t('widget.board.playVideo')"
          @click="emit('toggleVideo')"
        />
      </UTooltip>
      <UTooltip v-if="isMedia" :text="t('widget.board.replaceMedia')">
        <UButton
          icon="i-lucide-replace"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :loading="mediaUploading"
          :aria-label="t('widget.board.replaceMedia')"
          @click="emit('replaceMedia')"
        />
      </UTooltip>
      <UTooltip :text="t('widget.board.toFront')">
        <UButton icon="i-lucide-arrow-up-to-line" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.toFront')" @click="reorderBoardElements(props.dashboardId, [props.element.id], 'front')" />
      </UTooltip>
      <UTooltip :text="t('widget.board.toBack')">
        <UButton icon="i-lucide-arrow-down-to-line" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.toBack')" @click="reorderBoardElements(props.dashboardId, [props.element.id], 'back')" />
      </UTooltip>
      <UTooltip :text="element.above ? t('widget.board.sendBelow') : t('widget.board.bringAbove')">
        <UButton
          :icon="element.above ? 'i-lucide-send-to-back' : 'i-lucide-bring-to-front'"
          color="neutral"
          variant="ghost"
          size="xs"
          square
          :aria-label="element.above ? t('widget.board.sendBelow') : t('widget.board.bringAbove')"
          @click="patch({ above: !element.above })"
        />
      </UTooltip>
      <UTooltip :text="t('widget.board.lock')">
        <UButton icon="i-lucide-lock" color="neutral" variant="ghost" size="xs" square :aria-label="t('widget.board.lock')" @click="patch({ locked: true })" />
      </UTooltip>
      <UTooltip :text="t('widget.board.delete')">
        <UButton
          icon="i-lucide-trash-2"
          color="error"
          variant="ghost"
          size="xs"
          square
          :aria-label="t('widget.board.delete')"
          @click="removeBoardElement(props.dashboardId, props.element.id)"
        />
      </UTooltip>
    </template>
  </div>
</template>
