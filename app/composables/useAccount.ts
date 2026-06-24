export function useAccount() {
  const accountOpen = useState('nexow-account-open', () => false)
  return { accountOpen }
}
