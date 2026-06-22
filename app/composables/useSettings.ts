export function useSettings() {
  const settingsOpen = useState('nexow-settings-open', () => false)
  return { settingsOpen }
}
