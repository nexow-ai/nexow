// @vitest-environment node
//
// LIVE social-venue verification for the KEYLESS half of the social connectors:
// Bluesky, DEV Community, Hacker News, Lemmy and Mastodon all read public
// timelines with no credential at all, so a user can drop one into a widget with
// zero setup — which makes them exactly the connectors whose silent rot nobody
// would notice. (The keyed social venues — Telegram, X, YouTube, Discord,
// Spotify, Reddit, Strava — need a real user credential and are out of scope for
// an unattended suite.)
//
// Every test drives the venue through the adapter's OWN exported URL builder and
// its OWN mapper, so the assertions fail on the two drifts that actually happen:
// the endpoint moving, and the payload changing shape underneath a mapper that
// then quietly returns an empty feed.
//
// Transport: `fetchFeed` on these venues reads the public API from the BROWSER
// where CORS permits it. Each test records what the venue really serves today;
// see docs/browser-direct-connectors.md for the matrix.
//
// Gated: only runs with NEXOW_LIVE=1 (hermetic CI collects + skips).

import { describe, it, expect } from 'vitest'
import type { SocialPost } from '~/connections/contract'
import { blueskyFeedUrl, mapBlueskyPosts, normalizeBskyActor } from '~/connections/providers/bluesky'
import { devtoFeedUrl, mapDevtoArticles, normalizeDevtoTag } from '~/connections/providers/devto'
import { hnFeedUrl, mapHnHits } from '~/connections/providers/hackernews'
import { lemmyFeedUrl, mapLemmyPosts, normalizeLemmyInstance } from '~/connections/providers/lemmy'
import { mapMastodonStatuses, mastodonFeedUrl, normalizeInstance } from '~/connections/providers/mastodon'
import { LIVE, NET, corsAllowed, liveGet } from './liveHelpers'

const nowSec = () => Math.floor(Date.now() / 1000)

/**
 * Assert a mapped feed is REAL: non-empty, every post carrying the fields a
 * widget renders (an id, the right provider tag, some text) and a creation time
 * that is a plausible past instant rather than 0 or a parse artefact.
 *
 * `freshWithinSec` proves the feed is LIVE rather than a cached husk: at least
 * one post must be recent. It is deliberately generous — these are human
 * timelines, and a quiet weekend on a small instance is not a regression.
 */
function expectRealFeed(
  posts: SocialPost[],
  provider: string,
  opts: { min?: number; freshWithinSec?: number; requireText?: boolean } = {}
): void {
  const min = opts.min ?? 5
  expect(posts.length, `${provider} mapped ${posts.length} posts — the payload shape may have drifted`).toBeGreaterThanOrEqual(min)
  const now = nowSec()
  for (const p of posts) {
    expect(p.id, `${provider} post with no id: ${JSON.stringify(p)}`).toBeTruthy()
    expect(p.provider).toBe(provider)
    expect(typeof p.text).toBe('string')
    // createdAt is unix SECONDS; a millisecond value would land centuries ahead
    // and a failed ISO parse lands on 0 — both are mapper bugs worth catching.
    expect(Number.isFinite(p.createdAt)).toBe(true)
    expect(p.createdAt, `${provider} post has no parsed createdAt`).toBeGreaterThan(0)
    expect(p.createdAt, `${provider} createdAt ${p.createdAt} is in the future (ms/seconds mix-up?)`).toBeLessThanOrEqual(now + 3600)
  }
  if (opts.requireText !== false) {
    expect(posts.some((p) => p.text.trim().length > 0), `every ${provider} post mapped to empty text`).toBe(true)
  }
  if (opts.freshWithinSec) {
    const newest = Math.max(...posts.map((p) => p.createdAt))
    expect(now - newest, `${provider}'s newest post is ${now - newest}s old — the feed looks stale`).toBeLessThanOrEqual(
      opts.freshWithinSec
    )
  }
}

// ---------------------------------------------------------------------------
// Bluesky — the public AppView (public.api.bsky.app) needs no auth at all.
// NOTE the adapter's own caveat: keyword SEARCH is NOT reachable keyless
// (searchPosts is authenticated-clients-only), so only the two feed shapes the
// adapter actually builds are exercised here.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: bluesky (public AppView, keyless)', () => {
  it('the Discover feed maps through mapBlueskyPosts', NET, async () => {
    const url = blueskyFeedUrl({ limit: 25 })
    expect(url).toContain('app.bsky.feed.getFeed')
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Bluesky ACAO was ${acao}`).toBe(true)
    const posts = mapBlueskyPosts(json as Parameters<typeof mapBlueskyPosts>[0], { limit: 25 })
    // Discover is a firehose of the whole network — hours-fresh is conservative.
    expectRealFeed(posts, 'bluesky', { min: 10, freshWithinSec: 6 * 3600 })
    // Post URLs are reconstructed from handle + rkey; at least some must resolve.
    expect(posts.some((p) => p.url?.startsWith('https://bsky.app/profile/'))).toBe(true)
  })

  it('an author feed maps for a known account', NET, async () => {
    // A bare name defaults onto .bsky.social; 'bsky.app' already has a dot, so it
    // is used as-is — this pins that normalization against the live AppView.
    expect(normalizeBskyActor('bsky.app')).toBe('bsky.app')
    const url = blueskyFeedUrl({ channel: 'bsky.app', limit: 25 })
    expect(url).toContain('app.bsky.feed.getAuthorFeed')
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Bluesky author feed ACAO was ${acao}`).toBe(true)
    const posts = mapBlueskyPosts(json as Parameters<typeof mapBlueskyPosts>[0], { limit: 25 })
    // An official account posts rarely, so no freshness bound here.
    expectRealFeed(posts, 'bluesky', { min: 5 })
    // An author feed also carries that account's REPOSTS, and the mapper reads
    // the ORIGINAL poster's handle off each embedded post — so requiring every
    // handle to match would be asserting a bug. What must hold is that the actor
    // we asked for is actually represented in what came back.
    expect(posts.some((p) => p.handle === 'bsky.app'), 'the author feed contained none of the actor\'s own posts').toBe(true)
  })
})

// ---------------------------------------------------------------------------
// DEV Community — dev.to/api is fully public for article listings.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: devto (public articles API, keyless)', () => {
  it('the latest-articles listing maps through mapDevtoArticles', { timeout: 20_000, retry: 1 }, async () => {
    const url = devtoFeedUrl({ limit: 25 })
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `DEV.to ACAO was ${acao}`).toBe(true)
    const posts = mapDevtoArticles(json as Parameters<typeof mapDevtoArticles>[0], { limit: 25 })
    expectRealFeed(posts, 'devto', { min: 10, freshWithinSec: 7 * 24 * 3600 })
    // The mapper folds title + description + tags into `text` and keeps the
    // canonical article URL — both are what a widget renders. Cross-posted Forem
    // articles can point at an external canonical (e.g. org blogs), not dev.to.
    expect(posts.every((p) => typeof p.url === 'string' && /^https:\/\//.test(p.url))).toBe(true)
  })

  it('a tag listing filters server-side on the normalized tag', { timeout: 20_000, retry: 1 }, async () => {
    // Tags are lowercase and the filter is case-sensitive, so '#JavaScript' must
    // normalize before it reaches the URL or the listing silently comes back empty.
    expect(normalizeDevtoTag('#JavaScript')).toBe('javascript')
    const url = devtoFeedUrl({ query: '#JavaScript', limit: 25 })
    expect(url).toContain('tag=javascript')
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const posts = mapDevtoArticles(json as Parameters<typeof mapDevtoArticles>[0], { limit: 25 })
    expectRealFeed(posts, 'devto', { min: 5 })
  })
})

// ---------------------------------------------------------------------------
// Hacker News — read through the Algolia HN Search API (hn.algolia.com), which
// is keyless and CORS-open.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: hackernews (Algolia HN Search, keyless)', () => {
  it('the front page maps through mapHnHits with points + comment counts', NET, async () => {
    const url = hnFeedUrl({ limit: 25 })
    expect(url).toContain('tags=front_page')
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `HN Algolia ACAO was ${acao}`).toBe(true)
    const posts = mapHnHits(json as Parameters<typeof mapHnHits>[0], { limit: 25 })
    expectRealFeed(posts, 'hackernews', { min: 10, freshWithinSec: 7 * 24 * 3600 })
    // Every post links to its HN discussion, and the front page always has votes.
    expect(posts.every((p) => p.url?.startsWith('https://news.ycombinator.com/item?id='))).toBe(true)
    expect(posts.some((p) => (p.metrics?.likes ?? 0) > 0), 'no story carried a points count').toBe(true)
  })

  it('keyword search returns matching stories', NET, async () => {
    const url = hnFeedUrl({ query: 'rust', limit: 25 })
    expect(url).toContain('tags=story')
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const posts = mapHnHits(json as Parameters<typeof mapHnHits>[0], { limit: 25 })
    expectRealFeed(posts, 'hackernews', { min: 10 })
    expect(posts.some((p) => /rust/i.test(p.text)), 'no search hit mentioned the query term').toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Lemmy — every instance serves the same /api/v3 surface; the adapter defaults
// to lemmy.world. Federated software moves fast, so a v3 removal would break
// every Lemmy widget at once — this is the tripwire for that.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: lemmy (instance API v3, keyless)', () => {
  it('the default instance hot listing maps through mapLemmyPosts', NET, async () => {
    expect(normalizeLemmyInstance(undefined)).toBe('lemmy.world')
    const url = lemmyFeedUrl({ limit: 25 })
    expect(url).toContain('lemmy.world/api/v3/post/list')
    const { status, acao, json } = await liveGet(url)
    // The message has to be read off the STATUS, not guessed: a 503 from a
    // volunteer-run instance having a bad hour once got reported as "/api/v3 is
    // gone", which sent the triage after a version bump that never happened
    // (v3 answered 200 the same day; there is no /api/v4 on lemmy.world).
    expect(
      status,
      status >= 500
        ? `lemmy.world answered HTTP ${status} — the INSTANCE is unavailable right now; /api/v3 itself is unchanged`
        : `lemmy.world /api/v3 answered HTTP ${status} — the adapter may be targeting a removed API version`
    ).toBe(200)
    expect(corsAllowed(acao), `Lemmy ACAO was ${acao}`).toBe(true)
    const posts = mapLemmyPosts(json as Parameters<typeof mapLemmyPosts>[0], { limit: 25 })
    expectRealFeed(posts, 'lemmy', { min: 10, freshWithinSec: 7 * 24 * 3600 })
  })

  it('a community listing narrows to that community', NET, async () => {
    const url = lemmyFeedUrl({ channel: 'c/technology', limit: 25 })
    expect(url).toContain('community_name=technology')
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const posts = mapLemmyPosts(json as Parameters<typeof mapLemmyPosts>[0], { limit: 25 })
    expectRealFeed(posts, 'lemmy', { min: 5 })
  })
})

// ---------------------------------------------------------------------------
// Mastodon — instance API v1; the adapter defaults to mastodon.social.
// ---------------------------------------------------------------------------
describe.runIf(LIVE)('live: mastodon (instance API v1, keyless)', () => {
  it('the trending timeline maps through mapMastodonStatuses', NET, async () => {
    expect(normalizeInstance(undefined)).toBe('mastodon.social')
    const url = mastodonFeedUrl({ limit: 20 })
    expect(url).toContain('/api/v1/trends/statuses')
    const { status, acao, json } = await liveGet(url)
    expect(status).toBe(200)
    expect(corsAllowed(acao), `Mastodon ACAO was ${acao}`).toBe(true)
    const posts = mapMastodonStatuses(json as Parameters<typeof mapMastodonStatuses>[0], { limit: 20 })
    expectRealFeed(posts, 'mastodon', { min: 5, freshWithinSec: 14 * 24 * 3600 })
    // Statuses arrive as HTML; stripMastodonHtml must have produced plain text.
    expect(posts.some((p) => p.text.length > 0)).toBe(true)
    expect(posts.every((p) => !/<\/?(p|br|a)\b/i.test(p.text)), 'raw HTML survived stripMastodonHtml').toBe(true)
  })

  it('a hashtag timeline maps for a busy tag', NET, async () => {
    const url = mastodonFeedUrl({ query: '#bitcoin', limit: 20 })
    expect(url).toContain('/api/v1/timelines/tag/bitcoin')
    const { status, json } = await liveGet(url)
    expect(status).toBe(200)
    const posts = mapMastodonStatuses(json as Parameters<typeof mapMastodonStatuses>[0], { limit: 20 })
    expectRealFeed(posts, 'mastodon', { min: 5 })
  })
})
