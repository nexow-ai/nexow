// "Copy link" for a screen or a workspace.
//
// The address bar already mirrors where you are (`/?w=Forex&screen=Oanda` — see
// the deep-link engine), so the link exists whether or not anything surfaces it.
// This is what makes it DISCOVERABLE: a menu item on the thing itself, rather than
// a URL people have to notice and understand.
//
// The link is built from names rather than read off the address bar, so copying
// from the workspace rail gives you a link to THAT workspace even when you are
// looking at a different one.

import { screenLink } from '~/deeplink/params'
import { notify } from '~/utils/notify'

export function useCanvasLink() {
  const { t } = useI18n({ useScope: 'global' })

  async function copy(workspaceName: string, screenName?: string | null, widgetTitle?: string | null) {
    if (!import.meta.client) return
    const link = `${window.location.origin}${screenLink(workspaceName, screenName ?? null, widgetTitle ?? null)}`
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
