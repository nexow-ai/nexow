export function useConnectorsPanel() {
  const connectorsOpen = useState('nexow-connectors-open', () => false)
  return { connectorsOpen }
}
