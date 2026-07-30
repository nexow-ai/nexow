#!/usr/bin/env bun
// Live end-to-end check of the SOCIAL connectors.
//
// Unit tests cover the mappers and the URL/request builders with fixtures; this
// exercises the whole path against the real thing: provider adapter → the real
// Nitro proxy on a running server → the real platform API → the mapper → a
// SocialPost[]. That distinction matters — every defect this file was written to
// catch was invisible to fixtures, because each was a platform ACCESS change:
//
//   • Reddit's public JSON listings now 403 unauthenticated (hence the keyed
//     app-only OAuth transport, whose reachability this still checks).
//   • Bluesky's public AppView serves searchPosts to authenticated clients only.
//   • Mastodon instances gate /timelines/public (so the default feed is trends).
//   • StockTwits sits behind a Cloudflare challenge — which is why there is no
//     StockTwits connector.
//
// Run it after touching a social adapter, and periodically: these platforms
// change access rules without notice, and a green unit suite will not notice.
//
// Run it with BUN (it imports the .ts adapters directly, no build step):
//
//   bun run dev                                          # in another terminal
//   bun scripts/social-connectors-e2e.mjs                # defaults to :3000
//   NEXOW_BASE=http://localhost:3001 bun scripts/social-connectors-e2e.mjs
//
// Exits non-zero if any check fails, so CI can gate on it.

import { pathToFileURL } from 'node:url'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const BASE = process.env.NEXOW_BASE ?? 'http://localhost:3000'

// The adapters call Nuxt's auto-imported $fetch; point it at the running server.
globalThis.$fetch = async (url, opts = {}) => {
  const res = await fetch(`${BASE}${url}`, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body != null ? JSON.stringify(opts.body) : undefined
  })
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`)
  return res.json()
}

const load = async (name) => import(pathToFileURL(resolve(ROOT, `app/connections/providers/${name}.ts`)).href)

const { reddit } = await load('reddit')
const { hackernews } = await load('hackernews')
const { bluesky } = await load('bluesky')
const { mastodon } = await load('mastodon')
const { lemmy } = await load('lemmy')
const { devto } = await load('devto')

/** A check that must return posts: non-empty, and shaped like SocialPost. */
const feed = (name, run) => ({ name, kind: 'feed', run })
/** A check that only has to not throw (connect-time validation). */
const ok = (name, run) => ({ name, kind: 'ok', run })
/** A check that must throw, with a message matching `pattern`. */
const refuses = (name, pattern, run) => ({ name, kind: 'refuses', pattern, run })

const checks = [
  // Reddit is KEYED (app-only OAuth). Without credentials we can still prove the
  // transport reaches Reddit and that bad credentials map to a clean auth error
  // — the same bar the other keyed social venues (Telegram/X/YouTube/Discord/
  // Spotify) get from their proxy tests.
  refuses('reddit: bad credentials rejected cleanly', /401|unauthor|invalid|auth/i, () =>
    reddit.validate({ apiKey: 'not-a-real-id', meta: { secret: 'not-a-real-secret' } })
  ),

  ok('hackernews: validate', () => hackernews.validate({ apiKey: '', meta: {} })),
  feed('hackernews: front page', () => hackernews.fetchFeed({ limit: 3 }, null)),
  feed('hackernews: story search', () => hackernews.fetchFeed({ query: 'rust', limit: 3 }, null)),

  ok('bluesky: validate', () => bluesky.validate({ apiKey: '', meta: {} })),
  feed('bluesky: discover feed', () => bluesky.fetchFeed({ limit: 3 }, null)),
  feed('bluesky: author feed', () => bluesky.fetchFeed({ channel: 'bsky.app', limit: 3 }, null)),
  refuses('bluesky: keyword search refused with guidance', /authenticated session/i, () =>
    bluesky.fetchFeed({ query: 'bitcoin', limit: 3 }, null)
  ),

  ok('mastodon: validate', () => mastodon.validate({ apiKey: '', meta: {} })),
  feed('mastodon: trending (default)', () => mastodon.fetchFeed({ limit: 3 }, null)),
  feed('mastodon: hashtag', () => mastodon.fetchFeed({ query: '#news', limit: 3 }, null)),
  feed('mastodon: account', () => mastodon.fetchFeed({ channel: '@Mastodon', limit: 3 }, null)),

  ok('lemmy: validate', () => lemmy.validate({ apiKey: '', meta: {} })),
  feed('lemmy: hot (default)', () => lemmy.fetchFeed({ limit: 3 }, null)),
  feed('lemmy: community', () => lemmy.fetchFeed({ channel: 'technology', limit: 3 }, null)),
  feed('lemmy: post search', () => lemmy.fetchFeed({ query: 'bitcoin', limit: 3 }, null)),

  ok('devto: validate', () => devto.validate({ apiKey: '', meta: {} })),
  feed('devto: latest', () => devto.fetchFeed({ limit: 3 }, null)),
  feed('devto: tag', () => devto.fetchFeed({ query: 'rust', limit: 3 }, null)),
  feed('devto: author', () => devto.fetchFeed({ channel: 'ben', limit: 3 }, null))
]

const short = (s) => String(s ?? '').replace(/\s+/g, ' ').slice(0, 60)
let failed = 0

for (const check of checks) {
  try {
    if (check.kind === 'refuses') {
      let threw = false
      try {
        await check.run()
      } catch (e) {
        threw = true
        const msg = e instanceof Error ? e.message : String(e)
        if (!check.pattern.test(msg)) throw new Error(`wrong error shape: ${short(msg)}`)
      }
      if (!threw) throw new Error('expected this to be refused, but it succeeded')
      console.log(`PASS  ${check.name}`)
      continue
    }

    const result = await check.run()
    if (check.kind === 'ok') {
      console.log(`PASS  ${check.name}`)
      continue
    }

    const posts = result ?? []
    const first = posts[0]
    // A feed that answers 200 with nothing is a silent failure, so require a
    // post AND the fields every widget reads.
    if (!first?.id || typeof first.createdAt !== 'number' || typeof first.text !== 'string') {
      throw new Error(`empty or malformed feed: ${short(JSON.stringify(posts))}`)
    }
    console.log(`PASS  ${check.name} — ${posts.length} posts; first: ${short(first.text)}`)
  } catch (e) {
    failed++
    console.log(`FAIL  ${check.name} — ${short(e instanceof Error ? e.message : e)}`)
  }
}

console.log(failed ? `\n${failed} of ${checks.length} FAILED` : `\nALL ${checks.length} PASS`)
process.exit(failed ? 1 : 0)
