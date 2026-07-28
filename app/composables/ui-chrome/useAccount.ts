/** Tabs of the account side panel (AccountPanel). The editable profile moved
 *  to Community → You; its slot became Reputation. Notices is the device-local
 *  toast history (useNoticeHistory). */
export type AccountPanelTab = 'reputation' | 'usage' | 'notices' | 'tokenPacks' | 'plans'

export function useAccount() {
  const accountOpen = usePersistedBooleanState('nexow-account-open')
  // Outside surfaces (e.g. clicking your own profile in the Community feed) can
  // open the panel on a specific tab; AccountPanel watches this (nonce so
  // repeat requests re-fire).
  const accountTabRequest = useState<{ tab: AccountPanelTab, nonce: number } | null>(
    'nexow-account-tab-request',
    () => null
  )

  function openAccountTab(tab: AccountPanelTab) {
    accountOpen.value = true
    accountTabRequest.value = { tab, nonce: Date.now() }
  }

  return { accountOpen, accountTabRequest: readonly(accountTabRequest), openAccountTab }
}
