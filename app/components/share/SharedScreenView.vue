<script setup lang="ts">
// Read-only rendering of a shared dashboard payload: free widgets and groups
// painted at their fractional geometry, exactly the shapes the owner arranged —
// no drag, no resize, no editing. Group members' geometry is relative to their
// group's content area (the capture keeps it that way), so members are painted
// inside the group box; tab groups keep a working (read-only) tab strip.
import type { AssetGroup, AssetWidget, ScreenPayload } from '~/marketplace/assetTypes'
import type { SharedScreenWidgetMeta } from '~/types/sharedScreens'
import { connectorPorts } from '~/utils/dashboard/connectorPath'

const props = defineProps<{
  payload: ScreenPayload
  widgetMeta: SharedScreenWidgetMeta
  shareId: string
  updatedAt: string
}>()

const freeWidgets = computed(() =>
  props.payload.widgets.filter((w) => !w.groupRef && !w.hidden)
)

// Whiteboard annotations, split by layer: `under` paints before the widget
// boxes (DOM order = paint order here), `over` after them.
const boardUnder = computed(() => (props.payload.boardElements ?? []).filter((e) => !e.above))
const boardOver = computed(() => (props.payload.boardElements ?? []).filter((e) => e.above))
// What a connector can be attached to, by the ids/refs its ends name in the payload.
// Same nominal size SharedBoardElement routes in, so the fan-out matches the routes.
const boardPorts = computed(() => connectorPorts(props.payload.boardElements ?? [], boardBoxes.value, { w: 1440, h: 860 }))
const boardBoxes = computed(() => new Map<string, { fx: number; fy: number; fw: number; fh: number }>([
  ...props.payload.widgets.filter((w) => !w.groupRef).map((w) => [w.ref, w] as const),
  ...props.payload.groups.map((g) => [g.ref, g] as const),
  ...(props.payload.boardElements ?? []).map((e) => [e.id, e] as const)
]))

interface GroupEntry {
  group: AssetGroup
  members: AssetWidget[]
}

const groups = computed<GroupEntry[]>(() =>
  props.payload.groups
    .map((group) => ({
      group,
      members: props.payload.widgets.filter((w) => w.groupRef === group.ref && !w.hidden)
    }))
    .filter((entry) => entry.members.length)
)

// Scrolling screens can place boxes past 1 — size the canvas to the content so
// the visitor can scroll to it, like allowXScroll/allowYScroll on the owner side.
const extentX = computed(() => Math.max(1, ...props.payload.widgets.filter((w) => !w.groupRef).map((w) => w.fx + w.fw), ...props.payload.groups.map((g) => g.fx + g.fw), ...(props.payload.boardElements ?? []).map((e) => e.fx + e.fw)))
const extentY = computed(() => Math.max(1, ...props.payload.widgets.filter((w) => !w.groupRef).map((w) => w.fy + w.fh), ...props.payload.groups.map((g) => g.fy + g.fh), ...(props.payload.boardElements ?? []).map((e) => e.fy + e.fh)))

function boxStyle(b: { fx: number; fy: number; fw: number; fh: number }) {
  return {
    left: `${(b.fx / extentX.value) * 100}%`,
    top: `${(b.fy / extentY.value) * 100}%`,
    width: `${(b.fw / extentX.value) * 100}%`,
    height: `${(b.fh / extentY.value) * 100}%`
  }
}

// Member geometry is relative to the group's content area — plain percentages.
function memberStyle(m: AssetWidget) {
  return {
    left: `${m.fx * 100}%`,
    top: `${m.fy * 100}%`,
    width: `${m.fw * 100}%`,
    height: `${m.fh * 100}%`
  }
}

// Tab groups: the viewer can flip tabs (read-only interaction), seeded from the
// payload's active member.
const activeTab = ref<Record<string, string>>({})
function activeMemberOf(entry: GroupEntry): AssetWidget {
  const chosen = activeTab.value[entry.group.ref]
    ?? entry.group.activeMemberRef
    ?? entry.members[0]!.ref
  return entry.members.find((m) => m.ref === chosen) ?? entry.members[0]!
}
</script>

<template>
  <div class="h-full w-full overflow-auto">
    <div
      class="relative"
      :style="{ width: `${extentX * 100}%`, height: `${extentY * 100}%`, minWidth: '100%', minHeight: '100%' }"
    >
      <!-- Whiteboard annotations painted UNDER the widget boxes -->
      <div
        v-for="e in boardUnder"
        :key="e.id"
        class="absolute"
        :style="boxStyle(e)"
      >
        <ShareSharedBoardElement :element="e" :boxes="boardBoxes" :ports="boardPorts.get(e.id)" />
      </div>

      <!-- Free widgets -->
      <div
        v-for="w in freeWidgets"
        :key="w.ref"
        class="absolute p-1"
        :style="boxStyle(w)"
      >
        <ShareSharedWidgetTile
          :widget="w"
          :meta="widgetMeta[w.ref]"
          :share-id="shareId"
          :updated-at="updatedAt"
        />
      </div>

      <!-- Groups -->
      <div
        v-for="entry in groups"
        :key="entry.group.ref"
        class="absolute p-1"
        :style="boxStyle(entry.group)"
      >
        <div class="flex h-full w-full flex-col overflow-hidden rounded-lg border border-primary/40 bg-elevated/30">
          <div
            v-if="!entry.group.headerHidden"
            class="flex h-7 shrink-0 items-center gap-1 overflow-x-auto border-b border-default bg-elevated/50 px-2"
          >
            <span class="min-w-0 truncate text-xs font-medium text-default">{{ entry.group.title }}</span>
            <template v-if="entry.group.layout === 'tabs' && entry.members.length > 1">
              <span class="mx-1 h-4 w-px shrink-0 bg-border" />
              <button
                v-for="m in entry.members"
                :key="m.ref"
                type="button"
                class="shrink-0 rounded px-1.5 py-0.5 text-[11px] transition-colors"
                :class="activeMemberOf(entry).ref === m.ref
                  ? 'bg-primary/15 text-primary'
                  : 'text-muted hover:bg-elevated hover:text-default'"
                @click="activeTab[entry.group.ref] = m.ref"
              >
                {{ m.title }}
              </button>
            </template>
          </div>

          <div class="relative min-h-0 flex-1">
            <!-- Tabs: the active member fills the content area. -->
            <div
              v-if="entry.group.layout === 'tabs'"
              class="absolute inset-0 p-1"
            >
              <ShareSharedWidgetTile
                :key="activeMemberOf(entry).ref"
                :widget="activeMemberOf(entry)"
                :meta="widgetMeta[activeMemberOf(entry).ref]"
                :share-id="shareId"
                :updated-at="updatedAt"
              />
            </div>
            <!-- Mosaic / frozen layout: members at their relative geometry. -->
            <template v-else>
              <div
                v-for="m in entry.members"
                :key="m.ref"
                class="absolute p-0.5"
                :style="memberStyle(m)"
              >
                <ShareSharedWidgetTile
                  :widget="m"
                  :meta="widgetMeta[m.ref]"
                  :share-id="shareId"
                  :updated-at="updatedAt"
                />
              </div>
            </template>
          </div>
        </div>
      </div>

      <!-- Whiteboard annotations painted OVER the widget boxes -->
      <div
        v-for="e in boardOver"
        :key="e.id"
        class="absolute"
        :style="boxStyle(e)"
      >
        <ShareSharedBoardElement :element="e" :boxes="boardBoxes" :ports="boardPorts.get(e.id)" />
      </div>
    </div>
  </div>
</template>
