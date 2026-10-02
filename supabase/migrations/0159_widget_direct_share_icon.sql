-- A private widget share carries the widget's icon.
--
-- A widget may now have an icon its owner chose (`icon` on its head in user_docs, see
-- app/widgets/widgetIcon.ts): a square picture in the public `profile-posts` bucket, plus
-- what was chosen. The recipient of a share (0156) cannot read the sender's user_docs, so
-- without this the shared widget arrives — and is added — with the default face.
--
-- The icon is snapshotted the way the code is, at send time, from the sender's own head:
--
--   * `widget_direct_shares.icon` — nullable jsonb, readable by the two parties like the
--     rest of the row (the whole-table select grant of 0156 already covers it);
--   * a BEFORE INSERT trigger fills it from the sender's head, so it is set in the DATA
--     by whatever inserts a share (today only share_widget_direct) and cannot be supplied
--     by a client: any value an insert brings is replaced;
--   * an AFTER UPDATE trigger puts it on the recipient's copy when they accept, so
--     accept_widget_share needs no change either.
--
-- Triggers rather than new versions of share_widget_direct / accept_widget_share on
-- purpose: those two functions are being rewritten by another migration (0158 drops the
-- prompt from shares), and two migrations each carrying a full `create or replace` of the
-- same function would silently undo one another depending on the order they run in.
-- This one composes with either version of them.
--
-- Only a well-formed icon is copied (an object with an https `url`, the known keys, under
-- 2 kB); anything else is stored as null — the default icon. Clients built before this
-- migration select named columns and never see the new one; clients built after it ask
-- for `icon` separately and fall back to the default when the column is not there yet.

alter table public.widget_direct_shares
  add column if not exists icon jsonb;

alter table public.widget_direct_shares
  drop constraint if exists widget_direct_shares_icon;
alter table public.widget_direct_shares
  add constraint widget_direct_shares_icon check (
    icon is null or (jsonb_typeof(icon) = 'object' and char_length(icon::text) <= 2000)
  );

comment on column public.widget_direct_shares.icon is
  'The widget''s chosen icon at send time (its head''s `icon`, app/widgets/widgetIcon.ts), set by trigger; null for the default icon.';

-- The icon a head carries, reduced to the contract's keys, or null.
create or replace function public.sanitize_widget_icon(p_icon jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_icon is null or jsonb_typeof(p_icon) <> 'object' then null
    -- Length apart from the pattern: a regex bound above 255 is refused by Postgres
    -- ("invalid repetition count"), which is what breaks 0087's gallery check — see 0160.
    when char_length(coalesce(p_icon ->> 'url', '')) not between 11 and 1000 then null
    when (p_icon ->> 'url') !~* '^https://[^\s<>"'']+$' then null
    else nullif(jsonb_strip_nulls(jsonb_build_object(
      'kind', case
        when p_icon ->> 'kind' in ('image', 'emoji', 'glyph') then p_icon ->> 'kind'
        else 'image'
      end,
      'url', p_icon ->> 'url',
      'emoji', nullif(left(coalesce(p_icon ->> 'emoji', ''), 32), ''),
      'glyph', case
        when coalesce(p_icon ->> 'glyph', '') ~ '^[a-z0-9-]{1,64}$' then p_icon ->> 'glyph'
      end,
      'background', case
        when coalesce(p_icon ->> 'background', '') ~ '^#[0-9A-Fa-f]{6}$' then p_icon ->> 'background'
      end,
      'updatedAt', case
        when jsonb_typeof(p_icon -> 'updatedAt') = 'number' then p_icon -> 'updatedAt'
      end
    )), '{}'::jsonb)
  end;
$$;

-- ---------------------------------------------------------------------------
-- Send: snapshot the sender's icon
-- ---------------------------------------------------------------------------
create or replace function public.widget_direct_share_snapshot_icon()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  new.icon := (
    select public.sanitize_widget_icon(d.data -> 'icon')
    from public.user_docs d
    where d.user_id = new.sender_id
      and d.collection = 'widget'
      and d.doc_id = new.source_widget_id
      and not d.deleted
  );
  return new;
end;
$$;

drop trigger if exists widget_direct_shares_snapshot_icon on public.widget_direct_shares;
create trigger widget_direct_shares_snapshot_icon
  before insert on public.widget_direct_shares
  for each row execute function public.widget_direct_share_snapshot_icon();

-- ---------------------------------------------------------------------------
-- Accept: the recipient's copy wears it
-- ---------------------------------------------------------------------------
create or replace function public.widget_direct_share_copy_icon()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.user_docs d
  set data = jsonb_set(d.data, '{icon}', new.icon, true)
  where d.user_id = new.recipient_id
    and d.collection = 'widget'
    and d.doc_id = new.accepted_widget_id
    and not d.deleted
    and jsonb_typeof(d.data) = 'object';
  return null;
end;
$$;

drop trigger if exists widget_direct_shares_copy_icon on public.widget_direct_shares;
create trigger widget_direct_shares_copy_icon
  after update of accepted_widget_id on public.widget_direct_shares
  for each row
  when (
    new.icon is not null
    and new.accepted_widget_id is not null
    and new.accepted_widget_id is distinct from old.accepted_widget_id
  )
  execute function public.widget_direct_share_copy_icon();

-- Trigger functions are not callable as RPCs, and the sanitizer is a pure helper; neither
-- needs to be reachable from PostgREST.
revoke all on function public.sanitize_widget_icon(jsonb) from public, anon, authenticated;
revoke all on function public.widget_direct_share_snapshot_icon() from public, anon, authenticated;
revoke all on function public.widget_direct_share_copy_icon() from public, anon, authenticated;
