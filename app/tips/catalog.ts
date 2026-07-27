// Product tips shown as periodic toasts. Titles/descriptions live in i18n
// (`tips.items.<id>.title` / `.description`); icons stay here so the catalog
// remains a single source of tip identity.

export interface TipDef {
  id: string
  icon: string
}

export const TIP_CATALOG: readonly TipDef[] = [
  { id: 'rightClick', icon: 'i-lucide-mouse-pointer-click' },
  { id: 'shortcuts', icon: 'i-lucide-keyboard' },
  { id: 'groupWidgets', icon: 'i-lucide-group' },
  { id: 'linkWidgets', icon: 'i-lucide-link' },
  { id: 'lockDashboard', icon: 'i-lucide-lock' },
  { id: 'undoRedo', icon: 'i-lucide-undo-2' },
  { id: 'library', icon: 'i-lucide-library' },
  { id: 'marketplace', icon: 'i-lucide-store' },
  { id: 'copilot', icon: 'i-lucide-sparkles' },
  { id: 'bots', icon: 'i-lucide-bot' },
  { id: 'connectors', icon: 'i-lucide-unplug' },
  { id: 'themes', icon: 'i-lucide-palette' },
  { id: 'autohide', icon: 'i-lucide-panel-top' },
  { id: 'fullscreen', icon: 'i-lucide-maximize' },
  { id: 'panelButtons', icon: 'i-lucide-layout-panel-left' },
  { id: 'screenshot', icon: 'i-lucide-camera' },
  { id: 'community', icon: 'i-lucide-users' },
  { id: 'agents', icon: 'i-lucide-brain' },
  { id: 'multiSelect', icon: 'i-lucide-square-mouse-pointer' },
  { id: 'saveScreen', icon: 'i-lucide-save' }
] as const

export const TIP_INTERVAL_MS = 15 * 60 * 1000
export const TIP_TOAST_DURATION_MS = 10_000
