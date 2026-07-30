/** Tabs of the account side panel (AccountPanel). The editable profile moved
 *  to Community → You; its slot became Reputation. Notices is the account's durable
 *  platform-notice history — badges, promos, tips, alerts, errors — charted over
 *  time (useNoticeHistory over app/account/noticeDb). */
export type AccountPanelTab = 'reputation' | 'usage' | 'notices' | 'tokenPacks' | 'plans'

const ACCOUNT_TABS: readonly AccountPanelTab[] = ['reputation', 'usage', 'notices', 'tokenPacks', 'plans']

export function isAccountTab(value: string): value is AccountPanelTab {
  return (ACCOUNT_TABS as readonly string[]).includes(value)
}

export function useAccount() {
  const accountOpen = usePersistedBooleanState('nexow-account-open')
  // Which tab the panel is showing. SHARED rather than local to AccountPanel so
  // the URL can mirror it (`/?account=plans`) — a deep link needs to both set it
  // and read it back, and a ref inside the component can do neither.
  const accountTab = useState<AccountPanelTab>('nexow-account-tab', () => 'reputation')
  // Outside surfaces (e.g. clicking your own profile in the Community feed) can
  // open the panel on a specific tab; AccountPanel watches this (nonce so
  // repeat requests re-fire).
  const accountTabRequest = useState<{ tab: AccountPanelTab, nonce: number } | null>(
    'nexow-account-tab-request',
    () => null
  )

  function openAccountTab(tab: AccountPanelTab) {
    accountOpen.value = true
    accountTab.value = tab
    accountTabRequest.value = { tab, nonce: Date.now() }
  }

  return { accountOpen, accountTab, accountTabRequest: readonly(accountTabRequest), openAccountTab }
}
