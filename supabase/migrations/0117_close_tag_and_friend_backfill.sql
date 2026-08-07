-- Two corrections in the wake of 0116, which renamed the mutual-follow relation
-- from "contact" to friend.
--
-- 1. THE TAG CALLED 'friend' BECOMES 'close'. The private label registry has one
--    tag per kind of relationship (family, work, team, mentor…) and one of them
--    was itself called "friend" — fine while the relation was called a contact,
--    nonsense now: the app was asking you to tag a friend as Friend. "Close" is
--    what that tag always meant — the people you'd actually text on a Saturday.
--
-- 2. THE PAIR TABLE IS REBUILT FROM THE FOLLOW GRAPH. profile_friends is a
--    derived table: the truth is profile_follows, and the pair is exactly the
--    set of reciprocated follows. Anything the trigger missed (a follow written
--    while the trigger was being replaced, a row lost to an earlier fix) is
--    invisible to the user as a MISSING FRIEND, which is the one failure mode of
--    a derived table nobody can report because there is nothing to point at. So
--    it is re-derived from scratch here rather than trusted: cheap at today's
--    size, and correct by construction.
--
-- Both steps are idempotent, and both are safe to run again later.
--
-- Apply in the Supabase SQL editor or via `supabase db push`.

-- ---------------------------------------------------------------------------
-- 1. friend -> close
--
-- The DB does not constrain the slug set (the registry lives in
-- app/utils/community/friendTags.ts), so this is a plain value rewrite. The
-- primary key is (owner_id, friend_id, tag): if someone had somehow been
-- labelled both 'friend' and 'close', the update would collide, so the loser is
-- dropped first — one label, kept once.
-- ---------------------------------------------------------------------------

delete from public.profile_friend_tags a
where a.tag = 'friend'
  and exists (
    select 1 from public.profile_friend_tags b
    where b.owner_id = a.owner_id
      and b.friend_id = a.friend_id
      and b.tag = 'close'
  );

update public.profile_friend_tags set tag = 'close' where tag = 'friend';

-- ---------------------------------------------------------------------------
-- 2. Rebuild profile_friends from profile_follows
--
-- INSERT what reciprocity implies but the table is missing, then DELETE what the
-- table claims and the graph no longer backs. Ordered that way on purpose: a
-- delete-then-insert would blink every friendship out of existence for the
-- duration of the transaction, and the tag purge trigger hangs off that delete —
-- it would take every label with it.
--
-- The trigger is left alone for the same reason: it fires on profile_follows,
-- not on this table, so an insert here is inert. The delete below WILL fire
-- purge_friend_tags for any pair it removes, which is exactly right — those
-- labels describe a friendship that no longer exists.
-- ---------------------------------------------------------------------------

insert into public.profile_friends (profile_a, profile_b)
select distinct
  least(f.follower_id, f.following_id),
  greatest(f.follower_id, f.following_id)
from public.profile_follows f
join public.profile_follows back
  on back.follower_id = f.following_id
 and back.following_id = f.follower_id
on conflict do nothing;

delete from public.profile_friends fr
where not exists (
  select 1 from public.profile_follows f
  where f.follower_id = fr.profile_a and f.following_id = fr.profile_b
)
or not exists (
  select 1 from public.profile_follows f
  where f.follower_id = fr.profile_b and f.following_id = fr.profile_a
);

-- A block is supposed to sever both follows (0025's trigger), which drops the
-- pair on its own. Belt and braces, because a friendship surviving a block is
-- the one inconsistency here with a privacy cost rather than a cosmetic one.
delete from public.profile_friends fr
where exists (
  select 1 from public.profile_blocks b
  where (b.blocker_id = fr.profile_a and b.blocked_id = fr.profile_b)
     or (b.blocker_id = fr.profile_b and b.blocked_id = fr.profile_a)
);
