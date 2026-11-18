-- READ-ONLY diagnostics: which accounts have widgets whose docs did not all arrive?
--
-- A widget is a head ('widget') + one doc per version ('widget-version') + one per chat
-- message ('widget-chat'). The layout (boxes + titles) is a different table, so a box can
-- exist while its docs do not. Run in the Supabase SQL editor; nothing here writes.
--
--   1. heads_without_versions   the widget "came up empty": a head, no live code
--   2. versions_without_head    code with no head: rendered by the web client, a 404 on the
--                               old phone embed endpoint
--   3. dangling_pointer         head points at a version that has no doc
--   4. pointer_not_newest       head points at an OLDER version than the newest doc: either a
--                               deliberate restore or a stale device overwriting the pointer
--                               (before patch_user_doc; compare with updated_at/origin)
--
-- Per account; add `where user_id = '<uuid>'` to the CTEs to look at one person.

with heads as (
  select user_id, doc_id as widget_id, data->>'activeVersionId' as active_id, origin, updated_at
  from public.user_docs
  where collection = 'widget' and not deleted
),
versions as (
  select user_id,
         split_part(doc_id, ':', 1) as widget_id,
         split_part(doc_id, ':', 2) as version_id,
         coalesce((data->'version'->>'createdAt')::bigint, 0) as created_at
  from public.user_docs
  where collection = 'widget-version' and not deleted
),
newest as (
  select distinct on (user_id, widget_id) user_id, widget_id, version_id as newest_id
  from versions
  order by user_id, widget_id, created_at desc
),
per_widget as (
  select h.user_id, h.widget_id, h.active_id, h.origin, h.updated_at,
         n.newest_id,
         exists (select 1 from versions v where v.user_id = h.user_id and v.widget_id = h.widget_id) as has_versions,
         exists (select 1 from versions v where v.user_id = h.user_id and v.widget_id = h.widget_id and v.version_id = h.active_id) as pointer_ok
  from heads h
  left join newest n on n.user_id = h.user_id and n.widget_id = h.widget_id
)
select user_id,
       count(*) filter (where not has_versions)                                             as heads_without_versions,
       count(*) filter (where has_versions and active_id is not null and not pointer_ok)    as dangling_pointer,
       count(*) filter (where has_versions and pointer_ok and active_id <> newest_id)       as pointer_not_newest,
       count(*)                                                                             as widgets
from per_widget
group by user_id
having count(*) filter (where not has_versions) > 0
    or count(*) filter (where has_versions and active_id is not null and not pointer_ok) > 0
    or count(*) filter (where has_versions and pointer_ok and active_id <> newest_id) > 0
order by heads_without_versions desc, dangling_pointer desc, pointer_not_newest desc;

-- 2. versions_without_head (run separately; can be long on big tables)
-- select v.user_id, v.widget_id, count(*) as versions
-- from (select user_id, split_part(doc_id, ':', 1) as widget_id from public.user_docs
--       where collection = 'widget-version' and not deleted) v
-- where not exists (select 1 from public.user_docs h
--                   where h.user_id = v.user_id and h.collection = 'widget'
--                     and h.doc_id = v.widget_id and not h.deleted)
-- group by 1, 2 order by versions desc;
