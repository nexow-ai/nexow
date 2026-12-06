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
  `app/components/shell/Dock.vue` (the one always-mounted component) so switching
  accounts without a reload can't leave one person's chips on another's
  contacts.

---

## Badges

Tagging is also something you can earn a badge for. Seven tags get a three-tier
achievement in Account → Reputation, each wearing **its own tag icon** — so a
gold Work badge and a Work chip on a contact are visibly the same thing.

| Badge | Stat | Bronze / silver / gold |
|---|---|---|
| Friend | `friendTags` | 1 / 10 / 30 |
| Family | `familyTags` | 1 / 5 / 15 |
| Colleague | `workTags` | 1 / 10 / 30 |
| Teammate | `teamTags` | 1 / 8 / 25 |
| Classmate | `schoolTags` | 1 / 5 / 20 |
| Mentor | `mentorTags` | 1 / 3 / 10 |
| Favourites | `favoriteTags` | 1 / 5 / 15 |

Thresholds are scaled to how many people each relationship plausibly covers: a
gold Family at thirty would be nonsense, a gold Friend at three would be free.

Two rare medals round it out:

- **Plus one** (`tagPartner`, threshold 1). Partner is deliberately *not* a
  tiered badge. It is a one-person relationship, tiers must strictly increase,
  and "gold: three partners" is not a ladder this app should draw — so it is a
  single medal instead.
- **Rolodex** (`rolodex`, threshold 8) for using eight different tags at least
  once each. Breadth, not depth.

### Two decisions worth keeping

**Tagging pays no raw points.** There is no `POINT_WEIGHTS` entry for any tag
stat — points come only from tier bonuses. A tag is a private label you apply
for free, so paying per unit would make reputation a reward for relabelling your
own address book. The tier bonuses are bounded by actually having the contacts.

**Rolodex's threshold is a literal, not `CONTACT_TAGS.length`.** Tying it to the
registry would un-earn the medal for everyone the day a ninth tag ships, and an
earned badge must never be taken back.

### Adding a tag later

`ReputationStats` extends the tag stats:

```ts
export type ContactTagStats = Record<`${ContactTag}Tags`, number>
```

so a new tag in the registry immediately breaks the build at every place stats
are constructed. That is the point: you can't add a tag without deciding what it
means for reputation. Give it an entry in `CONTACT_TAG_TIERS` for a tiered
badge, or leave it out for none — but the decision is forced, not forgotten.

The badge surfaces (`ReputationTab`, `AchievementTimeline`, `BadgeModal`,
`ReputationStrip`) resolve titles, descriptions and thresholds from the id, so
none of them needed changing.
