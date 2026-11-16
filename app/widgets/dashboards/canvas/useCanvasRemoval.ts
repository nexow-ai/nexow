// DashboardCanvas: taking things off the canvas — closing one widget (exit motion,
// undo toast, phone confirm), cleaning the whole screen, and closing the screen.
import { ref, type Ref } from 'vue'
import type { useToast } from '#imports'
import type { Dashboard, Widget, useDashboards } from '~/composables/widgets/useDashboards'
import { CLOSE_MOTION_MS, useScreenClose } from '~/composables/widgets/useScreenClose'
import type { useWidgetLibrary } from '~/composables/library/useWidgetLibrary'

type Dashboards = ReturnType<typeof useDashboards>

export interface CanvasRemovalDeps {
  dashboard: () => Dashboard
  toast: ReturnType<typeof useToast>
  isPhone: Ref<boolean>
  widgetHasContent: ReturnType<typeof useWidgetLibrary>['widgetHasContent']
  removeWidget: Dashboards['removeWidget']
  clearWidgets: Dashboards['clearWidgets']
  undo: Dashboards['undo']
  t: (key: string, params?: Record<string, unknown>) => string
}

export function useCanvasRemoval({ dashboard, toast, isPhone, widgetHasContent, removeWidget, clearWidgets, undo, t }: CanvasRemovalDeps) {
  const confirmClearOpen = ref(false)

  async function confirmClear() {
    await clearWidgets(dashboard().id)
  }

  const confirmRemoveOpen = ref(false)
  const { closeScreen } = useScreenClose()

  async function confirmRemoveDashboard() {
    confirmRemoveOpen.value = false
    await closeScreen(dashboard())
  }

  // Single-widget removal. Every removal path (header close button, widget context
  // menu, the remove-widget shortcut) funnels through WidgetBox's `remove` emit.
  // Phones keep a confirm modal (easy to mis-tap the close control); desktop closes
  // immediately and offers a short undo toast — same undo stack the toolbar uses.
  const pendingRemove = ref<Widget | null>(null)
  const closingWidgetIds = ref<string[]>([])

  function showWidgetClosedToast(widget: Widget, saved: boolean) {
    // Horizontal puts Undo beside the close control; items-start + flex-col-reverse
    // restore the original top-aligned trash/X and stack Undo under X next to the
    // description (DOM order is Undo then Close, so reverse puts X on top).
    toast.add({
      title: t('widget.widgetClosedToast', { name: widget.title || t('widget.untitledWidget') }),
      description: saved ? t('widget.widgetClosedToastSaved') : undefined,
      icon: 'i-lucide-trash-2',
      color: 'neutral',
      duration: 5000,
      orientation: 'horizontal',
      ui: {
        root: 'items-start',
        description: 'text-xs text-muted',
        actions: 'flex-col-reverse items-end gap-1.5'
      },
      actions: [
        {
          label: t('header.toolbar.undo'),
          icon: 'i-lucide-undo-2',
          color: 'neutral',
          variant: 'outline',
          onClick: async () => { await undo() }
        }
      ]
    })
  }

  function widgetIsClosing(id: string): boolean {
    return closingWidgetIds.value.includes(id)
  }

  async function closeWidget(widget: Widget, showToast = false) {
    if (widgetIsClosing(widget.id)) return
    closingWidgetIds.value.push(widget.id)
    const dashboardId = dashboard().id
    try {
      const saved = await widgetHasContent(widget.id).catch(() => false)
      if (
        import.meta.client
        && !(typeof window.matchMedia === 'function'
          && window.matchMedia('(prefers-reduced-motion: reduce)').matches)
      ) {
        await new Promise(resolve => window.setTimeout(resolve, CLOSE_MOTION_MS))
      }
      const removed = await removeWidget(dashboardId, widget.id)
      if (removed !== false && showToast) showWidgetClosedToast(widget, saved)
    } finally {
      closingWidgetIds.value = closingWidgetIds.value.filter(id => id !== widget.id)
    }
  }

  function requestRemoveWidget(widget: Widget) {
    if (isPhone.value) {
      pendingRemove.value = widget
      return
    }
    void closeWidget(widget, true)
  }

  async function confirmRemoveWidget() {
    const widget = pendingRemove.value
    pendingRemove.value = null
    if (widget) await closeWidget(widget)
  }

  return {
    confirmClearOpen,
    confirmClear,
    confirmRemoveOpen,
    confirmRemoveDashboard,
    pendingRemove,
    widgetIsClosing,
    requestRemoveWidget,
    confirmRemoveWidget
  }
}
