# Contact tags

**Status:** shipped. The fourth rung of the social graph — Friend, Family, Partner, Work, …
**Migration:** `0105_contact_tags.sql`

---

## TL;DR

The graph had three rungs, and all three are **derived**:

| Rung | Meaning | Where it lives |
|---|---|---|
| follower | they follow you | `profile_follows` |
| following | you follow them | `profile_follows` |
| contact | both — a mutual follow | `profile_contacts` (trigger-maintained) |

A **tag** is the fourth, and the first one nobody can derive. Two people
following each other says nothing about whether they're friends, family or
coworkers, so a tag is *chosen*: the viewer puts it on a contact from that
person's profile, and only the viewer can see it.

```
profile_contact_tags (owner_id, contact_id, tag)   PK = all three
```

That is the entire data model. "Friend" is not a new edge — it is a label on an
existing one, which is why you can hold several at once (someone can be Family
*and* Work) and why adding "Neighbour" later costs a client release rather than
a migration.

---

## Two rules give the feature its shape

**1. Tags are private to the owner.** There is no policy that lets the tagged
person read the row and no RPC that returns another account's tags. Nobody is
ever told they were filed under "Work". This is an address-book label, not a
relationship announcement — and that difference is the whole reason the feature
is safe to use honestly.

**2. Tags only exist on contacts.** The insert policy requires a live
`profile_contacts` row (`public.are_contacts`), so you cannot label someone you
merely follow. A trigger on `after delete on profile_contacts` purges the labels
in both directions the instant the mutual follow breaks — which covers unfollow,
remove-contact *and* block in one place, including the paths that never touch
this table. A tag can never outlive the relationship it describes, and
re-connecting starts from a clean slate.

---

## The slug set lives in the client, not the DB

The column enforces the *shape* of a slug (`^[a-z][a-z0-9_]{0,23}$`) and nothing
more. `app/utils/community/contactTags.ts` is the registry: for each slug, its
icon, its colour and its i18n leaf.

```ts
friend   i-lucide-heart-handshake   emerald
family   i-lucide-house             amber
partner  i-lucide-handshake         rose
work     i-lucide-briefcase         blue
team     i-lucide-users-round       cyan
school   i-lucide-graduation-cap    violet
mentor   i-lucide-compass           orange
favorite i-lucide-star              yellow
```

Colour **and** icon both differ per tag. Colour alone excludes anyone who can't
separate amber from orange, and a row of identical tag icons in eight colours is
exactly that failure. A slug that isn't in the registry — an older or newer
client's — still renders, in neutral styling with a generic tag icon, because a
label the viewer set must never silently vanish.

---

## The pieces

| Piece | Where |
|---|---|
| Table, policies, purge trigger, `are_contacts` | `supabase/migrations/0105_contact_tags.sql` |
| `community_feed(…, p_contact_tag)` | same migration (7-arg; the 6-arg overload is dropped) |
| Slug / icon / colour registry | `app/utils/community/contactTags.ts` |
| Store (load, toggle, realtime, rebind) | `app/composables/community/useContactTags.ts` |
| Chips, tag menu, feed filter row | `app/components/community/ContactTag{Chips,Menu,Filter}.vue` |
| Feed argument + `setContactTag` | `app/composables/community/useCommunityFeed.ts` |

Surfaces that render them: the public profile hero, the in-panel profile peek,
the Contacts/Followers/Following lists in Messages, post-card headers (compact,
icons only), and the filter row under the Community feed's Contacts scope.

---

## Filtering the feed

`p_contact_tag` narrows the feed to authors the viewer filed under that tag. It
doesn't *need* `p_mode = 'contacts'` to be correct — a tag can only exist on a
contact — but the client sends both and the two predicates compose. Anonymous
callers get an empty result for any tag, exactly as `p_mode = 'contacts'`
already behaves.

The filter row is built from the tags **actually in use**, not from the
registry: offering "Mentor" to someone who has never tagged a mentor is a chip
that can only ever return an empty feed. The row stays hidden until the first
tag exists.

Leaving the Contacts scope clears the tag (`loadInitial`). A contact tag applied
to Discover would filter the feed by a row the viewer can no longer see.

---

## Gotchas

- **The RPC overload.** 0105 drops `community_feed(text, timestamptz, integer,
  text, text, text)` before creating the 7-argument version. Leaving both would
  have PostgREST resolve calls to whichever signature matched the arguments
  sent, so the filter would silently do nothing for any client that omits the
  new parameter. See the `rpc-overload-signature-drift` note.
- **Realtime is refcounted.** Chips render in a dozen places at once, so
  `startRealtime`/`stopRealtime` count subscribers and the channel closes when
  the last one leaves. A single privileged owner would mean a teardown race.
- **Tags follow the account, not the session.** `rebind()` is wired in
  `app/components/ui/Dock.vue` (the one always-mounted component) so switching
  accounts without a reload can't leave one person's chips on another's
  contacts.
