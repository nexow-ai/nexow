// Menu items for sharing a public link on any platform: the OS share sheet
// when the browser has one (mobile Safari/Chrome, some desktops), the big
// messengers/socials as web intents everywhere, email, and copy-link. Items
// are plain {label, icon, onSelect} rows so the same builder feeds
// UDropdownMenu groups, dropdown `children` submenus and UiContextMenu
// flyouts. The payload is a getter so menus built inside a computed always
// share the freshest URL/text.
import { notify } from '~/utils/notify'
import {
  SHARE_TARGETS,
  canNativeShare,
  emailShareHref,
  nativeShare,
  openShareTarget,
  type SharePayload
} from '~/utils/community/share'

export interface ShareMenuItem {
  label: string
  icon: string
  onSelect: () => void
}

export interface ShareMenuOptions {
  /** Append the copy-link row (default true). */
  copyLink?: boolean
  /** Toast title after copying (defaults to the generic "Link copied."). */
  copiedTitle?: string
}

export function useShareMenu() {
  const { t } = useI18n({ useScope: 'global' })

  async function copyShareLink(url: string, copiedTitle?: string) {
    if (!navigator?.clipboard) return
    await navigator.clipboard.writeText(url)
    notify({ level: 'success', title: copiedTitle ?? t('community.share.linkCopied') })
  }

  function shareMenuItems(payload: () => SharePayload, options: ShareMenuOptions = {}): ShareMenuItem[] {
    const items: ShareMenuItem[] = []
    if (canNativeShare()) {
      items.push({
        label: t('community.share.native'),
        icon: 'i-lucide-share',
        onSelect: () => { void nativeShare(payload()) }
      })
    }
    for (const target of SHARE_TARGETS) {
      items.push({
        label: target.label,
        icon: target.icon,
        onSelect: () => openShareTarget(target.href(payload()))
      })
    }
    items.push({
      label: t('community.share.email'),
      icon: 'i-lucide-mail',
      onSelect: () => openShareTarget(emailShareHref(payload()))
    })
    if (options.copyLink !== false) {
      items.push({
        label: t('community.share.copyLink'),
        icon: 'i-lucide-link',
        onSelect: () => { void copyShareLink(payload().url, options.copiedTitle) }
      })
    }
    return items
  }

  return { shareMenuItems, copyShareLink }
}
