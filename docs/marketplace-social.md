# The marketplace as a living place

A listing used to be a row you read once: a title, a price, and `install_count`.
Nothing about it moved while you looked at it, nothing told you anyone else had ever
looked at it, and there was no way to reach the person who made it.

Migration `0103_asset_social_and_lineage.sql` changes that in four ways.

## 1. Assets are posts

The decision everything else follows from: an asset does **not** get its own
reactions/comments/likes tables. It gets a backing `profile_posts` row, so the social
layer is the one posts already had — likes, comments, emoji reactions, realtime, and
the RLS that governs them.

`marketplace_assets.post_id` already existed, but only for *free, feed-shared* assets.
So a priced listing, a bot, an agent or a theme had no interaction surface at all,
because two different questions had been collapsed into one flag:

| question | now answered by |
|---|---|
| does this listing have somewhere to like/comment/react? | it always does — the post is always created |
| is this listing *advertised* in the discover feed? | `profile_posts.feed_listed` |

A priced listing is still kept out of the feed (its card's one-click install is the
wrong affordance for something you have to buy) — but it is now a thing people can
react to and discuss on its own page.

## 2. Views: a total and a presence

Two different facts, drawn differently on purpose.

- **`view_count`** — persisted, one row per `(asset, viewer)` in
  `marketplace_asset_views`, so refreshes and second tabs don't inflate it. Signed-in
  viewers are keyed by id; anonymous ones by a device-local random token. The author
  viewing their own listing is not counted.
- **presence** — who has the listing open *right now*, from the channel roster. Stored
  nowhere, gone when they leave, rendered as faces rather than a number.

`record_asset_view()` is idempotent, so the client calls it on every open and lets the
server decide. It returns the resulting total, so the UI shows the real number instead
of optimistically incrementing something it can't see.

> The anonymous key makes the count robust against refreshes, **not** against someone
> determined to inflate it. A view count is not an audited figure and must not be built
> as though it were.

## 3. The activity stream

`marketplace_activity` is append-only, written by the publish and install RPCs:

```
published   @alice published BTC Chart
forked      @bob   forked BTC Chart Pro from @alice
installed   @carol installed Weather Board
```

Public by construction — it describes a public marketplace. Denormalized
(`actor_username`, `title`, `origin_username`) so a row survives its asset being
withdrawn: a feed that erased its own history whenever a seller delisted would be a
worse record than none.

One table, three scopes, one component (`MarketplaceActivityFeed`):

| scope | surface |
|---|---|
| global | Discover |
| `actorId` | that person's profile |
| `lineageId` | that widget's public lineage page |

`useMarketplaceActivity` keeps one subscription and filters client-side, because a
scope may be either column or neither.

## 4. Lineage is a column

`lineage_id` and `forked_from_lineage_id` are lifted out of the payload jsonb at
publish time. The payload stays the source of truth for what an *installer* receives;
the columns are its projection for *queries* — so "what forked from this widget?" is
an indexed lookup rather than a scan. `widget_lineage(text)` returns a lineage's own
versions and everything descended from it, tagged `version` or `fork`.

## Reactions got a vocabulary

The reaction set was six emoji — a menu, not a vocabulary. The bar now shows eight
quick ones and opens the **DM picker** (`AccountMessagesEmojiPicker`, grouped, with
per-device recents) for everything else. The database only ever constrained emoji
*length*, so this needed no migration. A second "pick an emoji" implementation would
have drifted from the first.

## Testing a migration here

The local Supabase database has **no** migrations applied, so the only real test is to
build the schema from scratch:

1. create a scratch database;
2. apply stubs for the Supabase-managed schema (`auth.users`, `auth.mfa_factors`,
   `auth.sessions`, `storage.*`, the `extensions` schema, the `anon`/`authenticated`
   roles and the `supabase_realtime` publication);
3. `psql -v ON_ERROR_STOP=1 -f` every migration in order;
4. exercise the RPCs with `set local role authenticated` + `set local
   "request.jwt.claim.sub"` inside a transaction (`SET LOCAL` outside one is a no-op).

That is how 0097 and 0099 were verified: publish → fork → install → view, asserting the
lineage columns populate, the fork is recorded as a fork, every asset gets a post, a
priced listing is not feed-listed, and a repeat view does not double the count.
