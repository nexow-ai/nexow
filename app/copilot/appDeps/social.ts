// The Copilot's hands on people, messages, notifications, the marketplace and the library
// (part of useCopilotAppDeps).

import { matchByName } from '~/copilot/appActions'
import type { AppPerson, NotificationSource, CopilotAppDeps } from '~/copilot/copilotAppTools'
import { canDm, type RelationPerson } from '~/composables/community/useCommunityFriends'
import { useCommunityPeople, type CommunityPerson } from '~/composables/community/useCommunityPeople'
import { useCommunityMessages } from '~/composables/community/useCommunityMessages'
import { useDmGroupChat } from '~/composables/community/useDmGroupChat'
import { ANSWERABLE_NOTIFICATION_TYPES } from '~/composables/community/useCommunityNotifications'
import { ago, handle, NOTIFICATION_VERB } from './helpers'
import type { AppDepsContext } from './context'

export function socialDeps(x: AppDepsContext): Pick<CopilotAppDeps, 'findPeople' | 'messages' | 'notifications' | 'marketplace' | 'library'> {
  const { dashboards, c, inCtx, findWidget } = x

  function personFromRelation(p: RelationPerson): AppPerson {
    const relation = p.followedByViewer && p.followsViewer ? 'friend' : p.followsViewer ? 'follows you' : p.followedByViewer ? 'you follow them' : undefined
    return { id: p.id, username: p.username ?? '', displayName: p.display_name ?? undefined, canDm: canDm(p), relation }
  }

  function personFromSearch(p: CommunityPerson): AppPerson {
    const relation = p.relation === 'friend' ? 'friend' : p.relation === 'follower' ? 'follows you' : p.relation === 'following' ? 'you follow them' : undefined
    return {
      id: p.id,
      username: p.username ?? '',
      displayName: p.display_name ?? undefined,
      canDm: p.relation === 'friend' || p.relation === 'follower',
      relation
    }
  }

  async function findPeople(query: string): Promise<AppPerson[]> {
    const z = c()
    const q = query.trim().replace(/^@/, '').toLowerCase()
    if (!q) return []
    await z.friends.loadAll().catch(() => {})
    const seen = new Set<string>()
    const out: AppPerson[] = []
    const local = [...z.friends.friends.value, ...z.friends.followers.value, ...z.friends.following.value]
    for (const p of local) {
      if (seen.has(p.id)) continue
      const hay = `${p.username ?? ''} ${p.display_name ?? ''}`.toLowerCase()
      if (!hay.includes(q)) continue
      seen.add(p.id)
      out.push(personFromRelation(p))
    }
    const people = inCtx(() => useCommunityPeople())
    people.query.value = q
    await people.search().catch(() => {})
    for (const p of people.results.value) {
      if (seen.has(p.id) || p.relation === 'self' || !p.username) continue
      seen.add(p.id)
      out.push(personFromSearch(p))
    }
    return out.filter((p) => p.username)
  }

  return {
    findPeople,

    messages: {
      conversations: async (limit) => {
        const z = c()
        await z.conversations.load()
        const rows = z.conversations.conversations.value.slice(0, limit)
        if (!rows.length) return 'No conversations yet.'
        return rows.map((cv) => `- ${handle(cv.peer)}: ${cv.lastMessageMine ? 'You: ' : ''}${(cv.lastMessageBody ?? '').slice(0, 160)} (${ago(cv.lastMessageAt)})`).join('\n')
      },
      read: async (peer, limit) => {
        const m = inCtx(() => useCommunityMessages())
        await m.loadFor(peer.id)
        if (m.error.value) throw new Error(m.error.value)
        const rows = m.messages.value.filter((x) => !x.deleted_at).slice(-limit)
        if (!rows.length) return `No messages with @${peer.username} yet.`
        return rows.map((x) => `${x.sender_id === peer.id ? `@${peer.username}` : 'You'} (${ago(x.created_at)}): ${x.body}`).join('\n')
      },
      send: async (peer, text) => {
        const m = inCtx(() => useCommunityMessages())
        await m.loadFor(peer.id)
        const res = await m.send(text)
        if (res.error) throw new Error(`The message was not sent: ${res.error}`)
      },
      open: (peer) => {
        c().messagesPopup.openMessagesWith({ id: peer.id, username: peer.username, display_name: peer.displayName ?? null, avatar_url: null })
      },
      groups: async () => {
        const z = c()
        await z.dmGroups.load()
        return z.dmGroups.groups.value.map((g) => ({ id: g.id, title: g.title }))
      },
      readGroup: async (id, limit) => {
        const chat = inCtx(() => useDmGroupChat(id))
        await chat.load()
        const rows = chat.messages.value.filter((x) => !x.deletedAt).slice(-limit)
        if (!rows.length) return 'No messages in this group yet.'
        return rows.map((x) => `${x.sender?.username ? `@${x.sender.username}` : 'Someone'} (${ago(x.createdAt)}): ${x.body}`).join('\n')
      },
      sendGroup: async (id, text) => {
        const chat = inCtx(() => useDmGroupChat(id))
        const res = await chat.send(text)
        if (res.error) throw new Error(`The message was not sent: ${res.error}`)
      },
      openGroup: (id) => c().messagesPopup.openMessagesWithGroup(id)
    },

    notifications: {
      list: async (source: NotificationSource, unreadOnly, limit) => {
        const z = c()
        if (source === 'notices') {
          await z.notices.load()
          const since = z.notices.lastSeen.value
          const rows = z.notices.entries.value.filter((e) => !unreadOnly || e.at > since).slice(0, limit)
          if (!rows.length) return unreadOnly ? 'No new notices.' : 'No notices yet.'
          return rows.map((e) => `- [${e.kind}] ${e.title}${e.description ? ` — ${e.description}` : ''} (${ago(e.at)})`).join('\n')
        }
        if (!z.notifications.items.value.length) await z.notifications.load()
        const answerable = ANSWERABLE_NOTIFICATION_TYPES as readonly string[]
        const rows = z.notifications.items.value
          .filter((n) => source !== 'inbox' || answerable.includes(n.type))
          .filter((n) => !unreadOnly || !n.read)
          .slice(0, limit)
        if (!rows.length) return unreadOnly ? 'No unread notifications.' : 'No notifications yet.'
        return rows.map((n) => `- ${n.actor ? handle(n.actor) : 'Someone'} ${NOTIFICATION_VERB[n.type] ?? n.type} (${ago(n.created_at)})${n.read ? '' : ' — unread'}`).join('\n')
      },
      markRead: async (source) => {
        const z = c()
        if (source === 'notices') {
          z.notices.markSeen()
          return 'Marked the notices as seen.'
        }
        const unread = z.notifications.unreadCount.value
        await z.notifications.markAllRead()
        return unread ? `Marked ${unread} notification(s) as read.` : 'Everything was already read.'
      },
      open: (source) => {
        const z = c()
        if (source === 'social') z.notificationsPopup.openNotifications()
        else if (source === 'inbox') z.account.openInboxSection('inbox')
        else z.account.openInboxSection('notices')
      }
    },

    marketplace: {
      search: async (query, kind, limit) => {
        const rows = await c().marketplaceAssets.browse({ query, kind: kind as never, limit })
        if (!rows.length) return `No listings found${query ? ` for "${query}"` : ''}.`
        return rows.map((a) => `- ${a.assetId}: "${a.title}" (${a.kind}) by @${a.authorUsername ?? 'unknown'} · ${a.installCount} installs · ${a.priceUsdc > 0 ? `${a.priceUsdc} USDC` : 'free'}${a.description ? ` — ${a.description.slice(0, 140)}` : ''}`).join('\n')
      },
      open: (assetId) => c().marketplacePanel.openMarketItem(assetId),
      install: async (assetId, target) => {
        const z = c()
        const res = await z.assetInstall.installOrPrice(assetId, target)
        if (res.payment) {
          z.marketplacePanel.openMarketItem(assetId)
          return 'That listing is paid — it is open on screen; buying it needs the wallet there.'
        }
        if (!res.kind) throw new Error('The listing could not be installed.')
        return `Installed the ${res.kind} ${target === 'canvas' ? 'on the screen' : 'into the library'}.`
      }
    },

    library: {
      list: async (query, limit) => {
        const z = c()
        await z.library.loadLibrary()
        let rows = z.library.library.value
        if (query) {
          const q = query.toLowerCase()
          rows = rows.filter((e) => e.title.toLowerCase().includes(q))
        }
        if (!rows.length) return query ? `Nothing in the library matches "${query}".` : 'The library is empty.'
        return rows.slice(0, limit).map((e) => `- ${e.id}: "${e.title}" (${e.versions.length} version(s), saved ${ago(e.updatedAt)})`).join('\n')
      },
      deploy: async (ref) => {
        const z = c()
        await z.library.loadLibrary()
        const { hits } = matchByName(ref, z.library.library.value, (e) => e.title, (e) => e.id)
        if (hits.length !== 1) {
          throw new Error(hits.length ? `Several library entries match "${ref}": ${hits.slice(0, 6).map((e) => `"${e.title}"`).join(', ')}.` : `Nothing in the library is called "${ref}".`)
        }
        await dashboards.deployFromLibrary(hits[0]!)
        return `Put "${hits[0]!.title}" on the active screen.`
      },
      save: async (widgetId) => {
        const hit = findWidget(widgetId)
        if (!hit) throw new Error('That widget no longer exists.')
        const entry = await c().library.saveWidgetToLibrary(widgetId, hit.title)
        if (!entry) throw new Error('The widget has nothing to save yet.')
        return `Saved "${hit.title}" to the library.`
      }
    }
  }
}
