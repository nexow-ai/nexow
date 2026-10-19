<script setup lang="ts">
// The right-click info card shown on a top-level panel. Reads the shared scoped
// state for this panel id (opened by the panel's root @contextmenu via
// usePanelInfoMenu) and renders, through the shared UiContextMenu overlay, an info
// header (icon + title + description) plus quick actions: close the panel, hide its
// button from the panel bar, toggle panel layout behavior, and jump to panel settings.
//
// Content is derived from PANEL_ACTIONS (icon + labelKey) + i18n, so adding a panel
// to the registry is enough — no per-panel wiring here.
import type { ContextMenuItem } from '@nuxt/ui'

const props = defineProps<{ panelId: string }>()

const { t } = useI18n({ useScope: 'global' })
const { show: showReportBugModal } = useReportBugModal()
const { open, x, y, close } = usePanelInfoMenu(() => props.panelId)
const { setPanelOpen } = usePanelBehavior()
const { toggle } = usePanels()
const { openSettings } = useSettings()
const { behaviorItems } = usePanelBehaviorMenuItems()

// Custom panels aren't in PANEL_ACTIONS — resolve them from their own registry
// so the info card carries the user's title instead of rendering empty.
const { defFor: customPanelDef } = useCustomPanels()

const def = computed(() =>
  PANEL_ACTIONS.find(a => a.id === props.panelId)
  ?? (customPanelDef(props.panelId)
    ? { id: props.panelId, labelKey: 'customPanel', icon: customPanelDef(props.panelId)!.icon, label: customPanelDef(props.panelId)!.title }
    : null)
)

const header = computed(() => {
  const d = def.value
  if (!d) return undefined
  return {
    icon: d.icon,
    title: d.label ?? t(`header.${d.labelKey}`),
    description: t(`header.descriptions.${d.labelKey}`)
  }
})

const items = computed<ContextMenuItem[][]>(() => {
  const d = def.value
  if (!d) return []
  return [
    [
      {
        label: t('header.info.close'),
        icon: 'i-lucide-panel-right-close',
        onSelect: () => setPanelOpen(d.id, false)
      },
      // Bots and Agents have no header toggle, so there is nothing to hide.
      ...(d.headerButton === false
        ? []
        : [{
            label: t('header.info.hide'),
            icon: 'i-lucide-eye-off',
            onSelect: () => toggle(d.id)
          }])
    ],
    behaviorItems.value,
    [
      {
        label: t('header.info.settings'),
        icon: 'i-lucide-settings-2',
        // General hosts the panel behavior toggles (the Appearance tab is gone).
        onSelect: () => openSettings('general')
      }
    ],
    [
      {
        label: t('common.reportBug'),
        icon: 'i-lucide-bug',
        onSelect: () => showReportBugModal()
      }
    ]
  ]
})
</script>

<template>
  <UiContextMenu
    :open="open"
    :x="x"
    :y="y"
    :header="header"
    :items="items"
    :show-report-bug="false"
    @close="close"
  />
</template>
