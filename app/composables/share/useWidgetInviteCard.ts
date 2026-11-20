// One invitation, as a surface shows it: its state, the words for it, and the
// three answers (add to my screen / open / decline). The notification row and the
// message card both sit on this, over the one useWidgetShareInvites store — which
// is what keeps them saying the same thing.
//
// Adding puts the copy on the CURRENT screen without leaving it when the canvas is
// showing (useDashboards.placeOwnWidget — the `/?widget=<id>` deep link's own
// placement); anywhere else it hands off to that deep link, as /ws/<id> does.

import { notify } from '~/utils/notify'
import { widgetSharePath } from '~/utils/community/widgetShareUrl'
import { inviteActions, inviteRole, placeWithRetry } from '~/utils/share/widgetShareInvite'

export function useWidgetInviteCard(shareId: () => string, fallbackTitle: () => string | null | undefined = () => null) {
  const { t } = useI18n({ useScope: 'global' })
  const auth = useAuth()
  const route = useRoute()
  const store = useWidgetShareInvites()
  const dashboards = useDashboards()

  const entry = computed(() => store.entries.value[shareId()] ?? null)
  const invite = computed(() => entry.value?.invite ?? null)
  const status = computed(() => store.statusOf(shareId()))
  const role = computed(() => inviteRole(invite.value, auth.userId.value))
  const actions = computed(() => inviteActions(status.value, role.value))
  const busy = computed(() => entry.value?.busy ?? null)
  /** Looking for the added copy on the canvas. */
  const opening = ref(false)

  const title = computed(() =>
    invite.value?.title || fallbackTitle()?.trim() || t('community.widgetSharePage.title'))

  function nameOf(person: { display_name: string | null, username: string | null } | null | undefined): string {
    return person?.display_name || person?.username || t('community.post.unnamed')
  }
  const senderName = computed(() => nameOf(invite.value?.sender))
  const recipientName = computed(() => nameOf(invite.value?.recipient))

  /** The line under the title: who it is from, or where it stands. */
  const statusText = computed(() => {
    const sender = role.value === 'sender'
    switch (status.value) {
      case 'loading': return t('community.widgetInvite.loading')
      case 'error': return t('community.widgetInvite.error')
      case 'declined': return t('community.widgetInvite.declined')
      case 'unavailable': return t('community.widgetInvite.unavailable')
      case 'added':
        return sender
          ? t('community.widgetInvite.addedBy', { name: recipientName.value })
          : t('community.widgetInvite.added')
      default:
        return sender
          ? t('community.widgetInvite.sentTo', { name: recipientName.value })
          : t('community.widgetInvite.from', { name: senderName.value })
    }
  })

  const previewPath = computed(() => widgetSharePath(shareId()))

  function problemText(problem: string | undefined): string | undefined {
    if (problem === 'network') return t('community.widgetSharePage.network')
    if (problem === 'unavailable') return t('community.widgetSharePage.unavailable')
    if (problem === 'notFound') return t('community.widgetInvite.unavailable')
    return undefined
  }

  /** Show the viewer's copy: on this screen when the canvas is up, through the
   *  deep link otherwise. */
  async function reveal(widgetId: string, justAdded: boolean): Promise<void> {
    if (route.path !== '/') {
      await navigateTo(`/?widget=${encodeURIComponent(widgetId)}`, { external: true })
      return
    }
    const outcome = await placeWithRetry(() => dashboards.placeOwnWidget(widgetId))
    if (outcome === 'placed' || outcome === 'focused') {
      if (justAdded) {
        notify({
          level: 'success',
          source: 'share',
          title: t('community.widgetInvite.addedToast', { title: title.value }),
          force: true
        })
      }
      return
    }
    // Filed in the account, but this screen cannot take a box (locked, or a live
    // shared screen) or the copy has not replicated here yet.
    notify({
      level: 'warn',
      source: 'share',
      record: false,
      title: t('community.widgetInvite.notPlaced'),
      description: t('community.widgetInvite.notPlacedHint'),
      force: true
    })
  }

  /** "Add to my screen" — and "Open" once added (accept is idempotent). */
  async function add(): Promise<void> {
    if (busy.value || opening.value) return
    const wasAdded = status.value === 'added'
    const answer = await store.accept(shareId())
    if (!answer.ok || !answer.widgetId) {
      if (answer.problem) {
        const description = problemText(answer.problem)
        notify({
          level: 'error',
          source: 'share',
          title: t('community.widgetSharePage.addFailed'),
          ...(description ? { description } : {}),
          force: true
        })
      }
      return
    }
    opening.value = true
    try {
      await reveal(answer.widgetId, !wasAdded)
    } finally {
      opening.value = false
    }
  }

  async function decline(): Promise<void> {
    if (busy.value) return
    const answer = await store.decline(shareId())
    if (answer.ok || !answer.problem || answer.problem === 'notFound') return
    const description = problemText(answer.problem)
    notify({
      level: 'error',
      source: 'share',
      title: t('community.widgetInvite.declineFailed'),
      ...(description ? { description } : {}),
      force: true
    })
  }

  // A card on screen is a card whose state must be known.
  watch(shareId, (id) => { if (id) void store.ensure(id) }, { immediate: true })

  return {
    invite,
    status,
    role,
    actions,
    busy,
    opening,
    title,
    senderName,
    recipientName,
    statusText,
    previewPath,
    add,
    decline,
    markSeen: () => store.markSeen(shareId())
  }
}
