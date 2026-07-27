-- Notify authors when someone installs their marketplace assets.
--
-- marketplace_asset_installs (0067) already records exactly ONE row per
-- (asset, installer): the after-insert trigger below fires once per genuinely
-- new installer, and never on repeat installs — a conflict-skipped insert
-- fires no trigger, so the 0067 dedupe doubles as notification dedupe.
-- Anonymous installs create no row and therefore notify nobody; self-installs
-- are skipped like every other notification source (0015).

alter table public.profile_notifications
  drop constraint if exists profile_notifications_type_check;
alter table public.profile_notifications
  add constraint profile_notifications_type_check
    check (type in ('like', 'comment', 'follow', 'mention', 'reply', 'install'));

-- Point the notification at the asset's announcement post when there is one:
-- the inbox opens post-scoped rows on the post and falls back to the actor's
-- profile otherwise, so click-through works either way.
create or replace function public.notify_on_install()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_author uuid;
  v_post uuid;
begin
  select author_id, post_id into v_author, v_post
    from public.marketplace_assets
   where id = new.asset_id;
  if v_author is not null and v_author <> new.installer_id then
    insert into public.profile_notifications (recipient_id, actor_id, type, post_id)
    values (v_author, new.installer_id, 'install', v_post);
  end if;
  return null;
end;
$$;

drop trigger if exists marketplace_asset_installs_notify on public.marketplace_asset_installs;
create trigger marketplace_asset_installs_notify
  after insert on public.marketplace_asset_installs
  for each row execute procedure public.notify_on_install();
