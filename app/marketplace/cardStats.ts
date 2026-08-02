// The numbers a marketplace card shows, and how they read at card size.
//
// A card has room for a handful of characters per signal, so "1247 installs" cannot
// be spelled out — but it also must not lie by rounding a 999 up to 1k. Compact
// notation from 1000, one decimal below 10k, none above.
//
// Kept pure and Nuxt-free so the formatting is testable without a component, and so
// the same helper can serve the card, the listing page and the activity feed.

/** 0 → '0', 999 → '999', 1200 → '1.2k', 15400 → '15k', 2400000 → '2.4M'. */
export function compactCount(value: number): string {
  const n = Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0
  if (n < 1000) return String(n)
  if (n < 10_000) return `${trimZero((n / 1000).toFixed(1))}k`
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`
  if (n < 10_000_000) return `${trimZero((n / 1_000_000).toFixed(1))}M`
  return `${Math.round(n / 1_000_000)}M`
}

function trimZero(text: string): string {
  return text.endsWith('.0') ? text.slice(0, -2) : text
}

/** One signal on a card: an icon, a number, and what it means when hovered. */
export interface CardStat {
  id: 'installs' | 'views' | 'forks' | 'likes' | 'comments'
  icon: string
  value: number
  label: string
}

const STAT_ICONS: Record<CardStat['id'], string> = {
  installs: 'i-lucide-download',
  views: 'i-lucide-eye',
  forks: 'i-lucide-git-fork',
  likes: 'i-lucide-heart',
  comments: 'i-lucide-message-circle'
}

/**
 * The stats worth drawing, strongest first, ZEROES DROPPED.
 *
 * A row of "0 installs · 0 forks · 0 likes" is worse than no row: it makes a new
 * listing look rejected rather than new. What is absent is simply absent.
 *
 * `limit` is how many the card has room for at its current size.
 */
export function cardStats(
  counts: {
    installCount?: number
    viewCount?: number
    forkCount?: number
    likeCount?: number
    commentCount?: number
  },
  label: (id: CardStat['id'], value: number) => string,
  limit = 5
): CardStat[] {
  const ordered: { id: CardStat['id']; value: number }[] = [
    { id: 'installs', value: counts.installCount ?? 0 },
    { id: 'forks', value: counts.forkCount ?? 0 },
    { id: 'views', value: counts.viewCount ?? 0 },
    { id: 'likes', value: counts.likeCount ?? 0 },
    { id: 'comments', value: counts.commentCount ?? 0 }
  ]
  return ordered
    .filter((stat) => stat.value > 0)
    .slice(0, Math.max(0, limit))
    .map((stat) => ({
      id: stat.id,
      icon: STAT_ICONS[stat.id],
      value: stat.value,
      label: label(stat.id, stat.value)
    }))
}
