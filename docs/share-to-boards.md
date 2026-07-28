# Share to boards

**Status:** shipped. Inbound sharing from other apps (TikTok, Instagram, YouTube, anywhere) onto profile boards.
**Migration:** `0082_board_link_items.sql`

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

`app/pages/share.vue` reads it, resolves the preview, and saves.

**A repeat share costs zero taps inside Nexow**: once you have used a board, the
next share auto-lands on it and the page shows "Saved to X · Undo · Save to
another board". Undo deletes the row it just created, so the choice is never
taken away — it is deferred. A first-ever share has no board to guess, so it
asks. Public/private is the board's property, so the flow never asks that at
all.

Tap count from the TikTok app, honestly: Share → More → Nexow → done. The first
two taps belong to TikTok's own share panel; a PWA can only ever appear in the
*system* sheet behind "More".

---

## The pieces

| Piece | Where |
|---|---|
| `link` item kind + `meta jsonb` | `supabase/migrations/0082_board_link_items.sql` |
| Preview resolution (oEmbed → og: scrape) | `server/utils/linkPreview.ts` |
| Auth-gated endpoint | `server/api/boards/resolve-link.post.ts` |
| Snapshot parsing + provider labels/icons | `app/utils/community/boardLink.ts` |
| Payload stash / last board / resume | `app/composables/community/useShareTarget.ts` |
| Landing page | `app/pages/share.vue` |
| Write path | `useProfileBoards().addLinkItem()` |
| Tile rendering | `app/components/community/BoardView.vue` |
| In-app "Add link" | `app/components/community/BoardLinkModal.vue` |
| Desktop extension | `extension/` |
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

### Desktop browsers — extension

`extension/` (see its [README](../extension/README.md)) — a toolbar button and
right-click entries that open this same `/share` route. Load unpacked in
Chrome/Edge. It holds no credentials, requests no host permissions, and calls no
API; it opens a URL.

Bookmarklet, if you would rather not install anything:

```js
javascript:location.href='https://nexow.ai/share?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title)
```

### In the app — the board's "Add link" button

`CommunityBoardLinkModal`, on the owner toolbar of every board. Paste a URL (or
prose containing one) and it resolves and lands on that board. Same endpoint,
same write path — this is where desktop links actually come from, since nobody
uses a share sheet on a laptop.

### Anywhere — paste

`/share` with no payload shows a paste field. Zero platform dependencies.

---

## Watching it later, inside Nexow

A saved link is not just a bookmark. Where the provider offers a player, the
tile **becomes** that player on tap — board, Saved feed, or dashboard.

| Platform | Inline playback |
|---|---|
| YouTube / Shorts, Vimeo, SRG SSR | Full |
| TikTok | Full, via `tiktok.com/embed/v2/<id>` |
| Spotify, SoundCloud | Full |
| Instagram | Public posts render; some Reels show a poster and push to the app |
| X | Renders the post; video is inconsistent |
| Anything else | Card that opens the original |

Three rules hold everywhere, and they are the whole security posture:

1. **We build the player URL ourselves** from an id we parsed
   (`app/widgets/embedMedia.ts`). We never render oEmbed's `html` field — it is a
   blockquote plus a `<script>`, and running it would hand a third party script
   execution on our origin.
2. **We never re-host the media.** Embedding is the sanctioned path; copying
   someone's video onto our storage is a copyright and ToS problem. The trade is
   that playback needs a connection and a deleted post goes dark.
3. **Widget code never frames a third party.** Sandboxed code can't (its CSP
   sets `connect-src 'none'`, and providers refuse foreign origins), so canvas
   widgets call `ctx.embed.media()` and the *host* renders the player.

Iframes mount on demand — a board with twenty saved videos would otherwise spin
up twenty third-party players on first paint.

### Where saved content shows up

- **The board it was saved to** — `CommunityBoardView`.
- **Saved** — a tab in Community → You (`CommunitySavedLinksGrid`), every link
  across every board, newest first. Boards answer "what did I collect about X";
  this answers "what did I save last night".
- **The dashboard** — a board's menu has **Open on dashboard**, which builds a
  screen of players from its links (`app/community/boardWidgets.ts`, the
  `monitorWidgets` template pattern: deterministic code, no AI, no eval). Capped
  at 12 and it says so when it truncates.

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
  after redirects, so the provider is re-detected from the final URL — **and
  oEmbed is asked a second time with the resolved URL**. This is the real TikTok
  path: the app shares `vm.tiktok.com/…`, whose oEmbed endpoint rejects the short
  form, so without the retry every TikTok tile would fall back to the og: title
  ("TikTok") instead of the caption and creator. oEmbed wins that merge.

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

- Publishing the extension to the Chrome Web Store (it loads unpacked today).
- An iOS Shortcut published as an iCloud link (the recipe above is manual).
- `POST`/multipart share target, which would accept **images and videos** shared
  from the gallery straight into the existing `image`/`video` item kinds.
- Thumbnail caching into the `profile-posts` bucket (today the remote thumbnail
  URL is hotlinked with `referrerpolicy="no-referrer"`; it can rot).
- Twitch playback — its player requires a `parent` parameter matching the
  embedding hostname, which a pure resolver does not know.
- Offline viewing. It would mean downloading and re-hosting other people's
  videos; see rule 2 above.
