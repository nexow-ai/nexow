// One button per panel, for every surface that lists the panels: the header strip and
// the workspace rail on the canvas (HeaderPanels), and the navigation column of the
// app shell on the full-page views (ShellNav). The catalogue, its order and what is
// hidden come from usePanels; this adds what a button needs on top — its translated
// name, its shortcut, whether its panel is open, and how to toggle it.
//
// It exists so that those surfaces cannot drift apart. A panel added, renamed or
// reordered in usePanels (and given a case here) shows up everywhere at once; nothing
// outside this file maps a panel id to a label or to an open flag.

import { unreadBadge, useCommunityUnread } from '~/composables/community/useCommunityUnread'
import { COMMUNITY_ICON } from '~/composables/ui-chrome/useCommunity'
import { COPILOT_ICON } from '~/composables/ui-chrome/useCopilotPanel'

export interface PanelButton {
  id: string
  icon: string
  label: string
  kbds: string[]
  isOpen: () => boolean
  toggle: () => void
  /** Drawn in place of `icon` when set: the signed-in account's picture ('' = no
   *  picture yet → initials from `avatarAlt`). null/undefined = use the icon. */
  avatar?: string | null
  avatarAlt?: string
  /** What is waiting behind this toggle (unread messages, notifications…), as the
   *  badge reads it — undefined when nothing is. */
  badge?: string
  /** Custom (widget) panels only: take the panel off the strip. Absent on the
   *  built-in panels, which can be hidden but never removed. */
  remove?: () => void
  removeLabel?: string
}

export function usePanelButtons() {
  const { connectionsOpen } = useConnectionsPanel()
  const { libraryOpen } = useWidgetLibrary()
  const { copilotOpen } = useCopilotPanel()
  const { accountOpen } = useAccount()
  const { communityOpen } = useCommunity()
  const { settingsOpen } = useSettings()
  const { kbdsFor } = useShortcutConfig()
  const { t } = useI18n({ useScope: 'global' })
  const { orderedPanels, visiblePanels } = usePanels()
  const customPanels = useCustomPanels()
  const { defFor: customPanelDef, openRefFor: customPanelOpenRef } = customPanels

  // The Account toggle wears the signed-in account's picture instead of its icon —
  // the avatar IS the "which account am I" readout, so it belongs on the button
  // that opens that account. Signed out, the generic icon stays.
  const auth = useAuth()
  const accountAvatar = computed(() => (auth.isAuthenticated.value ? (auth.profile.value?.avatar_url ?? '') : null))
  const accountAvatarAlt = computed(() =>
    auth.profile.value?.display_name
    || auth.profile.value?.username
    || t('header.account')
  )

  // What is waiting in the Community panel, on its toggle — so a message or a
  // request is visible from the canvas without opening anything.
  const communityUnread = useCommunityUnread()

  function buttonFor(id: string): PanelButton | null {
    switch (id) {
      case 'connectors':
        return {
          id,
          icon: 'i-lucide-plug',
          label: t('header.connectors'),
          kbds: kbdsFor('toggle-connectors'),
          isOpen: () => connectionsOpen.value,
          toggle: () => { connectionsOpen.value = !connectionsOpen.value }
        }
      case 'library':
        return {
          id,
          icon: 'i-lucide-box',
          label: t('header.library'),
          kbds: kbdsFor('toggle-library'),
          isOpen: () => libraryOpen.value,
          toggle: () => { libraryOpen.value = !libraryOpen.value }
        }
      case 'copilot':
        return {
          id,
          icon: COPILOT_ICON,
          label: t('header.copilot'),
          kbds: kbdsFor('toggle-copilot'),
          isOpen: () => copilotOpen.value,
          toggle: () => { copilotOpen.value = !copilotOpen.value }
        }
      case 'account':
        return {
          id,
          icon: 'i-lucide-circle-user',
          label: t('header.account'),
          kbds: kbdsFor('toggle-account'),
          isOpen: () => accountOpen.value,
          toggle: () => { accountOpen.value = !accountOpen.value },
          avatar: accountAvatar.value,
          avatarAlt: accountAvatarAlt.value
        }
      case 'community':
        return {
          id,
          icon: COMMUNITY_ICON,
          label: t('header.community'),
          kbds: kbdsFor('toggle-community'),
          isOpen: () => communityOpen.value,
          toggle: () => { communityOpen.value = !communityOpen.value },
          badge: auth.isAuthenticated.value ? unreadBadge(communityUnread.total.value) : undefined
        }
      case 'settings':
        return {
          id,
          icon: 'i-lucide-settings',
          label: t('header.settings'),
          kbds: kbdsFor('toggle-settings'),
          isOpen: () => settingsOpen.value,
          toggle: () => { settingsOpen.value = !settingsOpen.value }
        }
    }
    // User-created custom panels: the label is the user's own title (no i18n key
    // can know it) and there is no shortcut — combos are a finite resource.
    const custom = customPanelDef(id)
    if (custom) {
      const openRef = customPanelOpenRef(custom.id)
      return {
        id,
        icon: custom.icon,
        label: custom.title,
        kbds: [],
        isOpen: () => openRef.value,
        toggle: () => { openRef.value = !openRef.value },
        // `removePanel` closes the panel first and only flags the record: the forked
        // widget, its history and the canvas original are untouched, and the header's
        // right-click menu offers it back. Reversible, hence no confirmation.
        remove: () => { void customPanels.removePanel(custom.id) },
        removeLabel: t('widget.toPanel.removePanel', { title: custom.title })
      }
    }
    return null
  }

  /** The buttons the user has not hidden, in their own order. */
  const panels = computed(() =>
    visiblePanels.value
      .map(a => buttonFor(a.id))
      .filter((p): p is PanelButton => p !== null)
  )

  /** Every button, hidden ones included, in the same order. */
  const allPanels = computed(() =>
    orderedPanels.value
      .map(a => buttonFor(a.id))
      .filter((p): p is PanelButton => p !== null)
  )

  return { buttonFor, panels, allPanels }
}
