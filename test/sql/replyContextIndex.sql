-- Disposable local database only: verify the long-thread lookup uses the
-- post/parent index rather than walking unrelated comments.
begin;
create table public.profile_post_comments(id uuid primary key, post_id uuid, parent_id uuid, created_at timestamptz, body text);
\ir ../../supabase/migrations/20261114134702_reply_context_index.sql
insert into public.profile_post_comments
select md5(i::text)::uuid, '00000000-0000-4000-8000-000000000001',
  case when i % 1000 = 0 then '00000000-0000-4000-8000-000000000002'::uuid else null end,
  now() - i * interval '1 second', 'unrelated or sibling'
from generate_series(1,30000) i;
analyze public.profile_post_comments;
explain (analyze, buffers)
select id, parent_id, body, created_at from public.profile_post_comments
where post_id='00000000-0000-4000-8000-000000000001'
  and parent_id='00000000-0000-4000-8000-000000000002'
  and created_at <= now()
order by created_at desc limit 11;
rollback;
