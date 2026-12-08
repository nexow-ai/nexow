<script setup lang="ts">
// A user-created custom panel: one widget, promoted off the canvas into the
// side-panel strip ("Turn into panel"). The shell is the house panel chrome
// (SettingsPanel's skeleton, parameterized by the panel's id); the body runs the
// panel's own FORKED widget record through the normal sandbox Runtime — same
// code path as a canvas tile, so connections, state and stats all just work.
//
// The heavy part (the runtime iframe) is v-if'd on the open flag: PanelStack's
// warm-up mounts every shell, and a closed panel must not boot a sandbox.
import type { CustomPanelDef } from '~/panels/customPanelStore'
// A panel re-boots its widget on every open, so the same still that covers a canvas
// widget's first boot covers this one's — same id space (the fork's own record), and
// useCustomPanels copies the source widget's preview onto it at fork time.
import { posterFor } from '~/widgets/posters'

const props = defineProps<{ panel: CustomPanelDef }>()

const { t } = useI18n({ useScope: 'global' })
const { openRefFor, removePanel, renamePanel } = useCustomPanels()
const { widthFor, overlayActive, panelResizable, isResizing } = usePanelBehavior()
const { isPanelExpanded } = usePanelExpand()

const open = openRefFor(props.panel.id)
const expanded = computed(() => open.value && isPanelExpanded(props.panel.id))
const panelInfo = usePanelInfoMenu(() => props.panel.id)

// The fork is immutable while panelized (nothing edits it), so one load per
// mount is enough — no need to re-read on every open/close flip.
const { activeCode, activeFiles, loadCode } = useWidgetCode()
const loaded = ref(false)
watch(open, async (o) => {
  if (!o || loaded.value) return
  await loadCode(props.panel.widgetId)
  loaded.value = true
}, { immediate: true })

const confirmRemove = ref(false)
</script>

<template>
  <aside
    class="relative h-full shrink-0 overflow-hidden"
    :class="[
      !expanded && overlayActive ? 'bg-default/80 backdrop-blur' : 'bg-default',
      open ? 'border-l border-default' : '',
      'transition-[background-color,backdrop-filter] duration-200 ease-out',
      isResizing ? '' : 'transition-[width] duration-200 ease-out'
    ]"
    :style="{ width: open ? widthFor(panel.id) + 'px' : '0px' }"
    @contextmenu.prevent="panelInfo.onContextMenu"
  >
    <UiPanelResizeHandle v-if="panelResizable && !expanded" :panel-id="panel.id" />
    <UiPanelInfoMenu :panel-id="panel.id" />
    <div
      class="flex flex-col"
      :class="expanded ? 'chrome-panel-expanded' : 'h-full'"
      :style="expanded ? undefined : { width: widthFor(panel.id) + 'px' }"
    >
      <header class="chrome-panel-header">
        <div class="flex min-w-0 items-center gap-2">
          <UIcon :name="panel.icon" class="size-4 shrink-0 text-muted" />
          <UiEditableLabel
            :model-value="panel.title"
            @update:model-value="(v: string) => renamePanel(panel.id, v)"
          />
        </div>
        <div class="flex items-center gap-1">
          <UButton
            icon="i-lucide-trash-2"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.toPanel.deleteConfirm')"
            @click="confirmRemove = true"
          />
          <UiPanelExpandButton :panel-id="panel.id" />
          <UButton
            icon="i-lucide-x"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            :aria-label="t('widget.toPanel.close')"
            @click="open = false"
          />
        </div>
      </header>

      <!-- The runtime owns the whole body — a widget fills its box the same way
           it fills a canvas tile. -->
      <div class="min-h-0 flex-1 overflow-hidden">
        <WidgetsRuntime
          v-if="open && loaded && activeCode"
          :code="activeCode"
          :files="activeFiles"
          :widget-id="panel.widgetId"
          :title="panel.title"
          :poster="posterFor(panel.widgetId) ?? null"
          stats="bg"
          class="h-full"
        />
        <!-- Same cover the runtime raises next, so the handoff does not blink. -->
        <div v-else-if="open && !loaded" class="relative h-full">
          <WidgetsBootPoster :poster="posterFor(panel.widgetId) ?? null" :label="t('widget.toPanel.loading')" />
        </div>
        <div
          v-else-if="open"
          class="flex h-full items-center justify-center px-6 text-center text-sm text-muted"
        >
          {{ t('widget.toPanel.missing') }}
        </div>
      </div>
    </div>

    <UiConfirmModal
      :open="confirmRemove"
      :title="t('widget.toPanel.deleteTitle')"
      :description="t('widget.toPanel.deleteBody', { title: panel.title })"
      :confirm-label="t('widget.toPanel.deleteConfirm')"
      :cancel-label="t('common.cancel')"
      @update:open="(v: boolean) => { confirmRemove = v }"
      @confirm="removePanel(panel.id)"
    />
  </aside>
</template>
