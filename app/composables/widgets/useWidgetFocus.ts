export type WidgetAction =
  | 'toggle-edit'
  | 'toggle-lock'
  | 'toggle-tile'
  | 'toggle-collapse'
  | 'minimize'
  | 'toggle-maximize'
  | 'toggle-fullscreen'
  | 'toggle-header'
  | 'remove'

type ActionHandler = (action: WidgetAction) => void

const handlers = new Map<string, ActionHandler>()

export function useWidgetFocus() {
  const focusedWidgetId = useState<string | null>('nexow-focused-widget', () => null)

  function registerHandler(widgetId: string, handler: ActionHandler) {
    handlers.set(widgetId, handler)
  }

  function unregisterHandler(widgetId: string) {
    handlers.delete(widgetId)
  }

  function dispatchAction(action: WidgetAction) {
    const id = focusedWidgetId.value
    if (!id) return
    handlers.get(id)?.(action)
  }

  return { focusedWidgetId, registerHandler, unregisterHandler, dispatchAction }
}
