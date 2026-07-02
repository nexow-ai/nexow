export function useAccount() {
  const accountOpen = usePersistedBooleanState('nexow-account-open')
  return { accountOpen }
}
