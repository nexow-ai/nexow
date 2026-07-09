-- Pinned posts: owners can pin a few of their posts to the top of their public
-- profile. Pinning must work at any time, unlike the 1-hour body-edit window
-- from 0020, so it runs through a security-definer RPC instead of a broad
-- UPDATE policy (which would also reopen body edits forever).

alter table public.profile_posts
  add column if not exists pinned_at timestamptz;

-- Orders the feed: pinned first (newest pin first), then the rest by recency.
create index if not exists profile_posts_profile_pinned_idx
  on public.profile_posts (profile_id, pinned_at desc nulls last, created_at desc);

create or replace function public.set_post_pinned(p_post_id uuid, p_pinned boolean)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_owner uuid;
begin
  if v_uid is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select profile_id into v_owner
  from public.profile_posts
  where id = p_post_id;

  if v_owner is null then
    raise exception 'Post not found' using errcode = 'P0002';
  end if;

  if v_owner <> v_uid then
    raise exception 'Not allowed' using errcode = '42501';
  end if;

  if p_pinned then
    if (
      select count(*)
      from public.profile_posts
      where profile_id = v_uid
        and pinned_at is not null
        and id <> p_post_id
    ) >= 3 then
      raise exception 'Pin limit reached' using errcode = 'P0001';
    end if;
    update public.profile_posts set pinned_at = now() where id = p_post_id;
  else
    update public.profile_posts set pinned_at = null where id = p_post_id;
  end if;
end;
$$;

grant execute on function public.set_post_pinned(uuid, boolean) to authenticated;
