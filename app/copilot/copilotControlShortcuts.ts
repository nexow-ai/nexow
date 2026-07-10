/** Shortcut ids for Copilot chat composer controls (Settings → Shortcuts → Copilot). */
export const COPILOT_CONTROL_SHORTCUT_IDS = [
  'copilot-new-chat',
  'copilot-toggle-controls',
  'copilot-toggle-connectors',
  'copilot-toggle-widgets',
  'copilot-toggle-web',
  'copilot-toggle-trading',
  'copilot-toggle-crt',
  'copilot-reasoning-fast',
  'copilot-reasoning-balanced',
  'copilot-reasoning-deep',
  'copilot-cycle-temperature'
] as const

export type CopilotControlShortcutId = (typeof COPILOT_CONTROL_SHORTCUT_IDS)[number]

export const COPILOT_CONTROL_SHORTCUTS = new Set<string>(COPILOT_CONTROL_SHORTCUT_IDS)
