<script setup lang="ts">
// The "Links" tab of the widget editor. Switches between the list of Links
// touching this widget (LinksTabList) and the per-link editor (LinksTabEditor),
// and owns the canvas "Link to…" prefill flow that opens straight into the editor.
// An auto-created but never-described link is discarded when the editor is left.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Widget } from '~/composables/widgets/useDashboards'
import { useLinks } from '~/composables/links/useLinks'

const props = withDefaults(
  defineProps<{
    widgetId: string
    widgetTitle: string
    siblings?: Widget[]
    /** When set (canvas "Link to…" gesture), prefill the new-link target. */
    prefillTargetId?: string
  }>(),
  { siblings: () => [] }
)

// `consumed` — the prefilled target has been handled, so the host can clear it
// (one-shot). `generated` — a link's code finished generating; the host returns to
// the widget view so the wiring is live immediately.
const emit = defineEmits<{ consumed: [], generated: [] }>()

const links = useLinks()
onMounted(links.load)

// Siblings on the same dashboard, excluding self — the linkable targets.
const linkable = computed(() => props.siblings.filter((w) => w.id !== props.widgetId))

const view = ref<'list' | 'edit'>('list')
const editingId = ref<string | null>(null)

function openEdit(id: string) {
  editingId.value = id
  view.value = 'edit'
}

// Completing a canvas link gesture lands straight on the edit screen: open the
// existing link if these two are already connected (either direction), otherwise
// create one and open it.
async function openForTarget(targetId: string) {
  await links.load()
  const existing = links.links.value.find(
    (l) =>
      (l.sourceWidgetId === props.widgetId && l.targetWidgetId === targetId) ||
      (l.sourceWidgetId === targetId && l.targetWidgetId === props.widgetId)
  )
  if (existing) openEdit(existing.id)
  else {
    const link = await links.create({ sourceWidgetId: props.widgetId, targetWidgetId: targetId })
    openEdit(link.id)
  }
}

watch(
  () => props.prefillTargetId,
  (id) => {
    if (id && linkable.value.some((w) => w.id === id)) {
      emit('consumed')
      void openForTarget(id)
    }
  },
  { immediate: true }
)

// A link auto-created by a canvas gesture but never described carries no code and
// no behaviour — discard it when the user leaves it, so abandoned links don't pile
// up (and don't draw stray lines on the canvas).
async function discardEmpty(id: string | null) {
  if (!id) return
  const l = links.links.value.find((x) => x.id === id)
  if (l && l.versions.length === 0) await links.remove(id)
}

async function backToList() {
  const id = editingId.value
  view.value = 'list'
  editingId.value = null
  await discardEmpty(id)
}

onBeforeUnmount(() => {
  // Leaving the editor (tab switch / closing the widget editor) without ever
  // generating drops the empty placeholder link.
  void discardEmpty(editingId.value)
})
</script>

<template>
  <LinksTabList
    v-if="view === 'list'"
    :widget-id="widgetId"
    :siblings="siblings"
    @edit="openEdit"
  />
  <LinksTabEditor
    v-else-if="editingId"
    :link-id="editingId"
    :widget-id="widgetId"
    :siblings="siblings"
    @back="backToList"
    @generated="emit('generated')"
  />
</template>
