/** Tabs of the account side panel (AccountPanel). Profile is first — the
 *  viewer's public self-surface plus owner inbox/requests/saved/badges.
 *  Reputation is the deep dive; Notices is durable platform-notice history
 *  (useNoticeHistory over app/account/noticeDb). */
export type AccountPanelTab = 'profile' | 'reputation' | 'usage' | 'notices' | 'tokenPacks' | 'plans'

/** Inner sections of Account → Profile (boards add their own ids at runtime).
 *  'feed' is the legacy name of Posts — kept so older callers still land right.
 *  'badges' is accepted and routed to Account → Reputation (trophy case left Profile). */
export type ProfileSection = 'feed' | 'inbox' | 'requests' | 'saved' | 'badges'

const ACCOUNT_TABS: readonly AccountPanelTab[] = ['profile', 'reputation', 'usage', 'notices', 'tokenPacks', 'plans']

export function isAccountTab(value: string): value is AccountPanelTab {
  return (ACCOUNT_TABS as readonly string[]).includes(value)
}

export function useAccount() {
  const accountOpen = usePersistedBooleanState('nexow-account-open')
  // Which tab the panel is showing. SHARED rather than local to AccountPanel so
  // the URL can mirror it (`/?account=plans`) — a deep link needs to both set it
  // and read it back, and a ref inside the component can do neither.
  const accountTab = useState<AccountPanelTab>('nexow-account-tab', () => 'profile')
  // Outside surfaces (e.g. clicking your own profile in the Community feed) can
  // open the panel on a specific tab; AccountPanel watches this (nonce so
  // repeat requests re-fire).
  const accountTabRequest = useState<{ tab: AccountPanelTab, nonce: number } | null>(
    'nexow-account-tab-request',
    () => null
  )
  // "Open Profile AT this section" intent. ProfileTab's inner tab is its own
  // component state; this is the only channel outside surfaces (a notification
  // row, a deep link) have to point at one. Nonce so repeat requests re-fire.
  const profileSectionRequest = useState<{ section: ProfileSection, nonce: number } | null>(
    'nexow-account-profile-section-request',
    () => null
  )

  function openAccountTab(tab: AccountPanelTab) {
    accountOpen.value = true
    accountTab.value = tab
    accountTabRequest.value = { tab, nonce: Date.now() }
  }

  /** Open Account → Profile already scrolled to one of its sections. */
  function openProfileSection(section: ProfileSection) {
    // Badges left Profile for the dedicated Reputation tab.
    if (section === 'badges') {
      openAccountTab('reputation')
      return
    }
    openAccountTab('profile')
    profileSectionRequest.value = { section, nonce: Date.now() }
  }

  /** ProfileTab clears the request once it has honoured it — otherwise the
   *  next mount would replay a months-old intent and override the user's tab. */
  function clearProfileSectionRequest() {
    profileSectionRequest.value = null
  }

  return {
    accountOpen,
    accountTab,
    accountTabRequest: readonly(accountTabRequest),
    profileSectionRequest: readonly(profileSectionRequest),
    openAccountTab,
    openProfileSection,
    clearProfileSectionRequest
  }
}
