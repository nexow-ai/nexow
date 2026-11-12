-- ---------------------------------------------------------------------------------
-- 0195 — a repo that starts publishing code can carry the code of its earlier commits.
--
-- 0193's push files each commit once and skips it from then on. That was right for the
-- metadata, but it left a gap the moment a repo's visibility RISES: a fork is registered
-- metadata-only (its owner's code stays with them until they publish), and a publish that
-- sent "the latest version only" opens the head alone. When that owner later publishes the
-- fork, or opens the whole history, the commits already in the registry stayed code-less
-- forever — every push of them was skipped.
--
-- Same function, one change: for a commit that already exists, its AUTHOR may attach the
-- body once, while the repo publishes code. A body is still never replaced (bodies stay
-- immutable — 0193's freeze trigger), a commit's metadata is untouched, and nobody can
-- attach code to someone else's commit. Everything else is 0193 verbatim.
-- ---------------------------------------------------------------------------------

create or replace function private.widget_repo_push_core(p_user uuid, p_lineage_id text, p_commits jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_repo public.widget_repos;
  v_username text;
  v_entry jsonb;
  v_id text;
  v_parent text;
  v_parent_lineage text;
  v_parent_n integer;
  v_n integer;
  v_created timestamptz;
  v_accepted text[] := '{}';
  v_skipped integer := 0;
  v_bytes bigint := 0;
  v_code text;
  v_waiting text[];
begin
  if p_user is null then
    raise exception 'sign in to push widget commits' using errcode = '28000';
  end if;
  if jsonb_typeof(p_commits) <> 'array' or jsonb_array_length(p_commits) > 50 then
    raise exception 'push 1 to 50 commits at a time' using errcode = '22023';
  end if;

  select * into v_repo from public.widget_repos where lineage_id = p_lineage_id for update;
  if not found then
    raise exception 'register the widget before pushing to it' using errcode = 'P0002';
  end if;
  if v_repo.owner_id is distinct from p_user then
    raise exception 'this widget belongs to someone else' using errcode = '42501';
  end if;
  if not (select allowed from public.hit_rate_limit('widget-repo-push:' || p_user::text, 2000, 3600000)) then
    raise exception 'too many widget commits this hour' using errcode = '54000';
  end if;

  select username into v_username from public.profiles where id = p_user;

  for v_entry in select value from jsonb_array_elements(p_commits) loop
    if jsonb_typeof(v_entry) <> 'object' then v_skipped := v_skipped + 1; continue; end if;
    v_id := public.widget_commit_id(v_entry ->> 'id');
    -- Never file a commit under a name the pusher is not: a commit stamped with
    -- another author is inherited, and lives in that author's repo.
    if v_id is null
       or (coalesce(v_entry ->> 'authorId', '') <> '' and v_entry ->> 'authorId' <> p_user::text)
    then
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- 0195: a commit already filed may still lack its CODE — it was pushed while the repo
    -- was metadata-only (a fork before its owner published it, or a "latest version only"
    -- publish). Once the repo publishes code, its author may attach the body, exactly once
    -- (bodies stay immutable). Nothing else about the commit changes.
    if exists (select 1 from public.widget_commits c where c.lineage_id = p_lineage_id and c.commit_id = v_id) then
      v_code := v_entry ->> 'code';
      if v_repo.visibility in ('source', 'public')
         and coalesce(v_code, '') <> ''
         and octet_length(v_code) <= 300000
         and exists (
           select 1 from public.widget_commits c
            where c.lineage_id = p_lineage_id and c.commit_id = v_id and c.author_id = p_user
         )
         and not exists (
           select 1 from public.widget_commit_bodies b
            where b.lineage_id = p_lineage_id and b.commit_id = v_id
         )
      then
        v_bytes := v_bytes + octet_length(v_code) + coalesce(octet_length((v_entry -> 'files')::text), 0);
        if v_bytes <= 4000000 then
          insert into public.widget_commit_bodies (lineage_id, commit_id, code, files, prompt)
          values (
            p_lineage_id, v_id, v_code,
            public.sanitize_widget_files(v_entry -> 'files'),
            case when v_repo.visibility = 'public' then nullif(left(coalesce(v_entry ->> 'prompt', ''), 4000), '') end
          )
          on conflict do nothing;
        end if;
      end if;
      v_skipped := v_skipped + 1;
      continue;
    end if;

    -- The parent: in this repo first, else anywhere in this widget's tree (a fork's
    -- first commit is built on a commit of the repo it forked).
    v_parent := public.widget_commit_id(v_entry ->> 'parentId');
    v_parent_lineage := null;
    v_parent_n := null;
    if v_parent is not null then
      select c.lineage_id, c.n into v_parent_lineage, v_parent_n
        from public.widget_commits c
       where c.commit_id = v_parent
         and (c.lineage_id = p_lineage_id or c.root_lineage_id = v_repo.root_lineage_id)
       order by (c.lineage_id = p_lineage_id) desc, c.pushed_at asc
       limit 1;
    end if;

    v_n := case
      when jsonb_typeof(v_entry -> 'n') = 'number'
           and (v_entry ->> 'n')::numeric between 0 and 1000000
        then floor((v_entry ->> 'n')::numeric)::integer
      else 0
    end;
    if v_parent_n is not null then v_n := greatest(v_n, v_parent_n + 1); end if;

    v_created := least(coalesce(private.widget_repo_ts(v_entry -> 'createdAt'), now()), now() + interval '5 minutes');

    insert into public.widget_commits (
      lineage_id, commit_id, root_lineage_id, parent_lineage_id, parent_commit_id, n,
      author_id, author_username, origin, model, code_hash, is_fork, created_at
    ) values (
      p_lineage_id, v_id, v_repo.root_lineage_id, v_parent_lineage, v_parent, v_n,
      p_user, v_username,
      case when v_entry ->> 'origin' in ('ai', 'manual', 'import', 'amend') then v_entry ->> 'origin' else 'ai' end,
      nullif(left(coalesce(v_entry ->> 'model', ''), 64), ''),
      nullif(left(coalesce(v_entry ->> 'codeHash', ''), 64), ''),
      coalesce((v_entry ->> 'fork') = 'true', false),
      v_created
    )
    on conflict do nothing;

    -- The body, when this repo publishes code. Bounded per push.
    v_code := v_entry ->> 'code';
    if v_repo.visibility in ('source', 'public') and coalesce(v_code, '') <> '' then
      v_bytes := v_bytes + octet_length(v_code) + coalesce(octet_length((v_entry -> 'files')::text), 0);
      if v_bytes <= 4000000 and octet_length(v_code) <= 300000 then
        insert into public.widget_commit_bodies (lineage_id, commit_id, code, files, prompt)
        values (
          p_lineage_id, v_id, v_code,
          public.sanitize_widget_files(v_entry -> 'files'),
          case when v_repo.visibility = 'public' then nullif(left(coalesce(v_entry ->> 'prompt', ''), 4000), '') end
        )
        on conflict do nothing;
      end if;
    end if;

    v_accepted := v_accepted || v_id;
  end loop;

  if array_length(v_accepted, 1) > 0 then
    update public.widget_repos r
       set commit_count = (select count(*) from public.widget_commits c where c.lineage_id = r.lineage_id),
           last_commit_at = (select max(c.created_at) from public.widget_commits c where c.lineage_id = r.lineage_id),
           head_commit_id = coalesce(
             public.widget_commit_id((select e ->> 'id' from jsonb_array_elements(p_commits) e
                                       where (e ->> 'head') = 'true' limit 1)),
             (select c.commit_id from public.widget_commits c where c.lineage_id = r.lineage_id
               order by c.created_at desc limit 1)
           )
     where r.lineage_id = p_lineage_id;

    -- Forks that were waiting on one of these commits are now verified, and move —
    -- with everything forked off them — under this widget's root.
    select array_agg(r.lineage_id) into v_waiting
      from public.widget_repos r
     where not r.fork_verified
       and r.forked_from_commit_id = any (v_accepted)
       and r.forked_from_lineage_id = p_lineage_id;
    if v_waiting is not null then
      update public.widget_repos set fork_verified = true where lineage_id = any (v_waiting);
      update public.widget_repos set fork_count = fork_count + array_length(v_waiting, 1) where lineage_id = p_lineage_id;
      perform private.widget_repo_reroot(v_waiting, v_repo.root_lineage_id);
    end if;
  end if;

  return jsonb_build_object('accepted', to_jsonb(v_accepted), 'skipped', v_skipped);
end;
$$;

revoke all on function private.widget_repo_push_core(uuid, text, jsonb) from public;
