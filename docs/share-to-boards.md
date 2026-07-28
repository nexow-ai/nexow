# Share to boards

**Status:** shipped. Inbound sharing from other apps (TikTok, Instagram, YouTube, anywhere) onto profile boards.
**Migration:** `20260729120000_board_link_items.sql`

---

## TL;DR

Boards ([moodboards](../supabase/migrations/0070_profile_boards.sql)) gained a
fifth item kind, `link`. A link is the original URL plus a **preview snapshot**
(title, thumbnail, author, provider) resolved once at save time. Tiles always
open the original — Nexow stores a label, never a copy.

Everything shared into Nexow lands on one route:

```
/share?url=…&title=…&text=…
```

`app/pages/share.vue` reads it, resolves the preview, and shows the board list.
Share sheet → tap a board → done. The last board used is promoted to a single
big button, so the repeat case is genuinely two taps. Public/private is the
board's property, so the flow never asks.

---

## The pieces

| Piece | Where |
|---|---|
| `link` item kind + `meta jsonb` | `supabase/migrations/20260729120000_board_link_items.sql` |
| Preview resolution (oEmbed → og: scrape) | `server/utils/linkPreview.ts` |
| Auth-gated endpoint | `server/api/boards/resolve-link.post.ts` |
| Snapshot parsing + provider labels/icons | `app/utils/community/boardLink.ts` |
| Payload stash / last board / resume | `app/composables/community/useShareTarget.ts` |
| Landing page | `app/pages/share.vue` |
| Write path | `useProfileBoards().addLinkItem()` |
| Tile rendering | `app/components/community/BoardView.vue` |
| Share target declaration | `nuxt.config.ts` → `pwa.manifest.share_target` |

---

## Entry points

### Android + desktop Chromium — Web Share Target

Declared in the manifest; **requires the PWA to be installed**. Once installed,
Nexow appears in the OS share sheet and shares navigate to `/share`. `GET`, not
`POST`, because the payload is a link — no service-worker form handling.

Android share sheets frequently put the link inside `text` ("Look at this
https://…") and leave `url` empty. `sharePayloadFromQuery` mines all three
params, so that case works.

### iOS — a Shortcut

Safari does **not** implement Web Share Target. The share sheet on iOS is fed by
app extensions, which need a native app. The no-native-app route is a Shortcut,
which shows up in the share sheet like any other action:

1. Shortcuts app → **+** → rename it "Save to Nexow".
2. Shortcut details → enable **Show in Share Sheet**, accept input types
   *URLs*, *Safari web pages*, *Text*.
3. Add action **URL** → `https://nexow.ai/share?url=` … actually build it as:
   **Text** → `https://nexow.ai/share?url=[Shortcut Input]`, then
   **URL Encode** the input if you add that step, then **Open URLs**.
4. From TikTok/Instagram/YouTube: Share → Save to Nexow.

Distribute it once as an iCloud link; users add it in a tap.

### Desktop browsers — bookmarklet

For sites you browse in a normal tab:

```js
javascript:location.href='https://nexow.ai/share?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)
```

A browser extension (toolbar button / right-click) is the nicer version of the
same thing and is not built yet.

### Anywhere — paste

`/share` with no payload shows a paste field. Zero platform dependencies.

---

## Sign-in survives the round trip

A signed-out share must not be lost, so the payload is stashed in
`sessionStorage` the moment it arrives:

- **Password sign-in** — modal, resolves in place, nothing to carry.
- **Google** — `signInWithOAuth` returns to the current *path* but drops the
  query. The stash is what restores the payload.
- **Email confirmation** — always lands on `/`. `pages/index.vue` calls
  `resumePendingShare()` once boot reaches `ready` (waiting for `ready` keeps it
  clear of the PKCE code exchange running on that same route) and hands the
  share back to `/share`.

The stash clears on a successful save, not before.

---

## Preview resolution

`resolveLinkPreview()` tries keyless **oEmbed** first (YouTube, TikTok, Vimeo,
Spotify, SoundCloud, Reddit), then falls back to scraping `og:`/`twitter:` tags.

- **Instagram/Facebook oEmbed has required a Facebook app access token since
  2020**, so those go through the scrape path, which Instagram frequently
  blocks. That is expected: the tile degrades to a URL card with the share
  sheet's own title, and the save still succeeds. Registering an FB app is the
  only way to improve it.
- Failure is never fatal. Only an invalid or blocked URL throws.
- Short links (`vm.tiktok.com`, `pin.it`, `t.co`) reveal their true source only
  after redirects, so the provider is re-detected from the final URL.

### Security boundary

The URL comes from outside, and the server fetches it — this is an SSRF surface.
It reuses `normalizeWebEmbedUrl` from `server/utils/webEmbeds.ts` (https only, no
credentials, no custom ports, no private/loopback hosts). Every URL that comes
*back out* of a scraped page (`og:image`, `og:url`) runs the same gate before it
is stored, and `parseBoardLinkMeta` re-checks it on read — a thumbnail becomes an
`<img src>` on our own page. The endpoint is auth-gated: anonymous callers do not
get to make our server fetch arbitrary URLs.

---

## Service worker note

`navigateFallbackDenylist` sends single-segment paths (`/username`) to the worker
for real SSR. `/share` is carved out of that rule so an installed PWA serves it
from the cached shell instead of the network. Shares carrying a query string
already miss the pattern (workbox matches `pathname + search`); the carve-out is
what saves a bare `/share`.

---

## Not built

- Browser extension (toolbar button, right-click "Save to Nexow").
- `POST`/multipart share target, which would accept **images and videos** shared
  from the gallery straight into the existing `image`/`video` item kinds.
- Thumbnail caching into the `profile-posts` bucket (today the remote thumbnail
  URL is hotlinked with `referrerpolicy="no-referrer"`; it can rot).
- Rich embeds (YouTube iframe, TikTok blockquote) inside the tile.
