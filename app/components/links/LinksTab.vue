<script setup lang="ts">
// The "Wires" tab of the widget editor (link* identifiers are the internal name).
// Switches between the list of wires touching this widget (LinksTabList) and the
// per-wire editor (LinksTabEditor), and owns the canvas "Wire to…" prefill flow
// that opens straight into the editor.
// An auto-created but never-described link is discarded when the editor is left.
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useLinks } from '~/composables/links/useLinks'
import { useLinkableWidgets } from '~/composables/links/useLinkableWidgets'

const props = defineProps<{
  widgetId: string
  widgetTitle: string
  /** When set (canvas "Link to…" gesture), prefill the new-link target. */
  prefillTargetId?: string
  /**
   * The SELECTED version's whole source (every file, see `scannableCode`) — what the
   * list statically scans for the data sources this build actually reads.
   *
   * Passed down rather than read here so the tab reflects the version the builder is
   * showing (the Chat rail's pick), not whatever the widget happens to be running:
   * the wiring of v4 and the wiring of v9 are different facts, and the tab used to be
   * unable to state either.
   */
  versionCode?: string
}>()

// `consumed` — the prefilled target has been handled, so the host can clear it
// (one-shot).
const emit = defineEmits<{ consumed: [] }>()

const links = useLinks()
onMounted(links.load)

const { byId: linkableById } = useLinkableWidgets(() => props.widgetId)

const view = ref<'list' | 'edit'>('list')
const editingId = ref<string | null>(null)
// A prompt the list already resolved from a sentence (LinksNlComposer): the editor
// runs it on open, so "describe it → wired" is one step rather than two.
const autoPrompt = ref('')
// The link a generation just produced, marked in the list on the way back (see
// onGenerated). It belongs to that one return trip, so opening any editor clears it —
// a later visit shouldn't find a row still tinted from something made minutes ago.
const justWiredId = ref<string | null>(null)

function openEdit(id: string) {
  editingId.value = id
  autoPrompt.value = ''
  view.value = 'edit'
  justWiredId.value = null
}

function openGenerated(id: string, prompt: string) {
  editingId.value = id
  autoPrompt.value = prompt
  view.value = 'edit'
  justWiredId.value = null
}

// Completing a canvas link gesture lands straight on the edit screen. create() is an
// upsert on the pair, so this opens the link these two already have rather than
// stacking a second one on top of it — the load() first is what makes that lookup see
// links this tab has not read yet.
async function openForTarget(targetId: string) {
  await links.load()
  const link = await links.create({ sourceWidgetId: props.widgetId, targetWidgetId: targetId })
  openEdit(link.id)
}

watch(
  () => props.prefillTargetId,
  (id) => {
    if (id && linkableById.value.has(id)) {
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
  autoPrompt.value = ''
  await discardEmpty(id)
}

// Generation used to hand control to the host, which switched the widget back to its
// running view — so the moment the wiring existed you were thrown out of the tab that
// manages it, without ever seeing it join "My wiring", and tweaking it meant navigating
// back in. The link is live either way (LinksHost runs it off the canvas, not off this
// panel), so landing on the list is strictly more use: the new row is there, marked, and
// one click from being tested or adjusted. The tab strip's "Widget" tab is the way back
// to the running widget, and it is always visible.
async function onGenerated() {
  justWiredId.value = editingId.value
  await backToList()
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
    :widget-title="widgetTitle"
    :version-code="versionCode"
    :highlight-id="justWiredId"
    @edit="openEdit"
    @auto-generate="openGenerated"
  />
  <LinksTabEditor
    v-else-if="editingId"
    :link-id="editingId"
    :widget-id="widgetId"
    :widget-title="widgetTitle"
    :auto-prompt="autoPrompt"
    @back="backToList"
    @generated="onGenerated"
  />
</template>
