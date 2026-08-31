// "Copy link" for a screen or a workspace.
//
// The address bar already mirrors where you are (`/?x=1&y=2` — see the deep-link
// engine), so the link exists whether or not anything surfaces it. This is what
// makes it DISCOVERABLE: a menu item on the thing itself, rather than a URL people
// have to notice and understand.
//
// The link is built from the POSITIONS it is handed rather than read off the address
// bar, so copying from the workspace rail gives you a link to THAT workspace even
// when you are looking at a different one.

import { screenLink } from '~/deeplink/params'
import { notify } from '~/utils/notify'

export function useCanvasLink() {
  const { t } = useI18n({ useScope: 'global' })

  /** Both positions are 1-based, as they appear in the URL: `y` counts down the
   *  workspace rail, `x` across the screen tabs of that workspace. */
  async function copy(
    workspacePosition?: number | null,
    screenPosition?: number | null,
    widgetTitle?: string | null
  ) {
    if (!import.meta.client) return
    const link = `${window.location.origin}${screenLink(workspacePosition, screenPosition, widgetTitle ?? null)}`
    try {
      await navigator.clipboard.writeText(link)
      notify({ level: 'success', title: t('common.linkCopied'), description: link })
    } catch {
      // No clipboard permission (or an insecure origin): show the link so it can
      // still be copied by hand rather than failing silently.
      notify({ level: 'info', title: t('common.linkCopied'), description: link })
    }
  }

  return { copyCanvasLink: copy }
}
