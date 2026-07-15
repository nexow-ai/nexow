// Open/close flag for the Bots "Mission Control" overlay — the full-screen fleet
// cockpit launched from the docked Bots panel. Unlike the panel open-flags (which
// persist across reloads via usePersistedBooleanState), this is PLAIN session state:
// auto-reopening a full-screen takeover on every page load is disorienting, so the
// cockpit always starts closed and is opened deliberately (button or shortcut).
export function useBotsMissionControl() {
  const mcOpen = useState<boolean>('bots-mc-open', () => false)
  return { mcOpen }
}
