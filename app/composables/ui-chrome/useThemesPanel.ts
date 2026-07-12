// Themes panel state — follows the useBots/useAgentsPanel pattern.
// Manages whether the Themes panel is open/closed and handles layout constraints.

export const useThemesPanel = () => {
  const themesOpen = useState<boolean>('themes-panel-open', () => false)
  return { themesOpen }
}
