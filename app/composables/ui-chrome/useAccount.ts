/** Tabs of the account side panel (AccountPanel). Profile is first — the same
 *  public self-surface the world sees, plus editing and board creation for the
 *  owner. Inbox is the DM hub, the same one the Community panel carries
 *  (AccountMessagesTab hub). Reputation is your points, level and badge wall (its Badges / History
 *  shelf lives in useReputationPanel, so any surface can point at one). Inbox
 *  groups the owner-only surfaces Profile used to carry (answerable
 *  notifications, connection requests, saved links) as subtabs. Contacts is the
 *  private address book of friends grouped by friend tags. Notices is durable
 *  platform-notice history (useNoticeHistory over app/account/noticeDb). Plans
 *  hosts Plans / Packs / Billing as subtabs.
 *
 *  Reputation was a top-level panel for a while (2026-08-30 → 2026-11-01); it
 *  folded back in here to thin the header strip. Store, which left with it, now
 *  lives inside the Marketplace panel — its old deep links are rerouted in
 *  useDeepLinks. */
export type AccountPanelTab = 'profile' | 'inbox' | 'reputation' | 'usage' | 'plans'

/** Inner sections of Account → Profile (boards add their own ids at runtime).
 *  'feed' is the legacy name of Posts — kept so older callers still land right. */
export type ProfileSection = 'feed'

/** Subtabs of Account → Inbox. */
export type InboxSection = 'inbox' | 'requests' | 'saved' | 'notices'

/** Subtabs of Account → Plans (subscription plans, credit packs, invoice history). */
export type PlansSection = 'plans' | 'packs' | 'billing'

const ACCOUNT_TABS: readonly AccountPanelTab[] = ['profile', 'inbox', 'reputation', 'usage', 'plans']

/** Legacy `tokenPacks` (`/?account=tokenPacks`) resolves to Plans (Packs subtab via
 *  openPlansSection — callers that only need the tab use this).
 *
 *  `store` / `mine` deliberately resolve to NOTHING here: they name the Store view
 *  of the Marketplace panel now, and useDeepLinks routes them there before asking. */
export function resolveAccountTab(value: string): AccountPanelTab | null {
  if (value === 'tokenPacks') return 'plans'
  return isAccountTab(value) ? value : null
}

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
  // Same idea for Account → Inbox's subtabs.
  const inboxSectionRequest = useState<{ section: InboxSection, nonce: number } | null>(
    'nexow-account-inbox-section-request',
    () => null
  )
  // Same idea for Account → Plans' subtabs (Plans / Packs / Billing).
  const plansSectionRequest = useState<{ section: PlansSection, nonce: number } | null>(
    'nexow-account-plans-section-request',
    () => null
  )

  function openAccountTab(tab: AccountPanelTab) {
    accountOpen.value = true
    accountTab.value = tab
    accountTabRequest.value = { tab, nonce: Date.now() }
  }

  /** Open Account → Profile already scrolled to one of its sections. */
  function openProfileSection(section: ProfileSection) {
    openAccountTab('profile')
    profileSectionRequest.value = { section, nonce: Date.now() }
  }

  /** Open Account → Inbox already on one of its subtabs. */
  function openInboxSection(section: InboxSection) {
    // Inbox lives in the Community panel now.
    useCommunity().openCommunityTab('inbox')
    inboxSectionRequest.value = { section, nonce: Date.now() }
  }

  /** Open Account → Plans already on one of its subtabs. */
  function openPlansSection(section: PlansSection) {
    openAccountTab('plans')
    plansSectionRequest.value = { section, nonce: Date.now() }
  }

  /** ProfileTab / InboxTab / PlansTab clear their request once they've honoured
   *  it — otherwise the next mount would replay a months-old intent and override
   *  the user's tab. */
  function clearProfileSectionRequest() {
    profileSectionRequest.value = null
  }

  function clearInboxSectionRequest() {
    inboxSectionRequest.value = null
  }

  function clearPlansSectionRequest() {
    plansSectionRequest.value = null
  }

  return {
    accountOpen,
    accountTab,
    accountTabRequest: readonly(accountTabRequest),
    profileSectionRequest: readonly(profileSectionRequest),
    inboxSectionRequest: readonly(inboxSectionRequest),
    plansSectionRequest: readonly(plansSectionRequest),
    openAccountTab,
    openProfileSection,
    openInboxSection,
    openPlansSection,
    clearProfileSectionRequest,
    clearInboxSectionRequest,
    clearPlansSectionRequest
  }
}
