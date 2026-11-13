// What a finished join attempt says to the person — the same from every Join button.
// Nothing is silent any more: a cancel gets a quiet "try again", a wallet that didn't
// connect says so (with the one fix that usually works: unlock Phantom first), and
// anything else names its error.
import { notify } from '~/utils/notify'

export function useJoinFeedback() {
  const { t } = useI18n({ useScope: 'global' })
  return (code: string | null): void => {
    if (!code) return
    if (code === 'rejected') {
      notify({ level: 'info', title: t('dao.onboard.rejected') })
      return
    }
    notify({
      level: 'error',
      title: t(`dao.errors.${code}`, t(`community.dao.errors.${code}`, t('community.dao.errors.unknown'))),
      description: code === 'wallet_connect_failed' ? t('dao.errors.unlockHint') : undefined
    })
  }
}
