-- Make profiles live: anon needs SELECT to receive Realtime postgres_changes on
-- the public /<username> page, and the table must be in the realtime publication
-- so metadata/theme edits stream to visitors without a reload.

grant select on table public.profiles to anon;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'profiles'
  ) then
    alter publication supabase_realtime add table public.profiles;
  end if;
end $$;
