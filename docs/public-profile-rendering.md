# Public profile rendering

Nexow uses Nuxt hybrid rendering for account profile pages:

- `/` is the main workspace app and must remain client-rendered (`ssr: false`).
- `/<username>` is a public profile/feed page and must be server-rendered for SEO/GEO.

Nuxt needs global SSR enabled to render any route on the server, then route rules opt
the app shell back into SPA mode:

```ts
// nuxt.config.ts
export default defineNuxtConfig({
  ssr: true,
  routeRules: {
    '/': { ssr: false }
  }
})
```

Do not set global `ssr: false`; that makes public username pages client-only and
delays indexed content until hydration.

## Pages contract

Because `app/pages/` enables Nuxt file-based routing, `/` must be represented by an
index page:

| Route | File | Rendering |
|---|---|---|
| `/` | `app/pages/index.vue` | SPA via `routeRules['/'].ssr = false` |
| `/<username>` | `app/pages/[username].vue` | SSR by default |

`app/app.vue` should render `<NuxtPage />`. Do not branch manually in `app.vue` based
on `route.path`; once pages are enabled, missing `app/pages/index.vue` causes `/` to
404.

## Public data flow

`app/pages/[username].vue` uses `await useAsyncData(...)` to fetch a public profile
snapshot during SSR:

```ts
const { data } = await useAsyncData(
  () => `public-profile:${username.value}`,
  () => $fetch(`/api/public-profile/${username.value}`)
)
```

The server endpoint `server/api/public-profile/[username].get.ts` returns only public
profile/feed fields. The page passes that snapshot to `AccountPublicProfile`, so the
first HTML response already contains the profile card, feed text, and media tags.
After hydration, the same component starts Supabase Realtime and updates the feed
dynamically.

## Owner edit mode

The account panel reuses the same public profile component in editable mode:

- public page: `AccountPublicProfile` with `initialProfile` / `initialPosts`
- account panel: `AccountPublicProfile editable panel`

This keeps the owner view visually identical to the public page, with small edit
controls and the post composer added only for the authenticated owner.

## Checklist for changes

When touching public profile routing:

1. Keep `ssr: true` globally.
2. Keep `routeRules['/'] = { ssr: false }`.
3. Keep `app/pages/index.vue` present for `/`.
4. Keep public username data loaded with `await useAsyncData` or equivalent
   server-compatible data fetching.
5. Do not import client-only composables into server API files; shared types belong
   in `app/types/`.
6. Run `bun run typecheck`.
7. Check both `curl -I http://localhost:3001/` and a username route return `200 OK`.
