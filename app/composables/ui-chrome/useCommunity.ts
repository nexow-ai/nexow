export function useCommunity() {
  const communityOpen = useState('nexow-community-open', () => false)
  return { communityOpen }
}
