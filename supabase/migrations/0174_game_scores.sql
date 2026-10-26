-- GAME LEADERBOARDS — the server side of ctx.scores.
--
-- A mini-game widget (Stack, Snake, a quiz…) gets a world leaderboard: everyone
-- playing the same game shares one board, whether their copy came from the
-- marketplace, a template or a share. The game is named by a stable key the HOST
-- derives (never the widget code):
--
--   game_key = the widget's lineage id (app/widgets/lineage.ts)
--              — or, for a widget that predates lineage, its own widget id.
--
-- A lineage id survives every straight copy (install, template, share, deploy),
-- which is exactly "same game of origin = same board". It changes on a FORK —
-- someone else editing the code — and that is deliberate: a fork can change the
-- rules, so it starts a board of its own instead of polluting the original's.
--
-- WHAT IS PROTECTED
--   * Identity: auth.uid() is the only player a submit can write for.
--   * The game: a submit is accepted only for a key the caller actually holds —
--     a live widget head in their own user_docs whose lineage (or id) is the key —
--     or a lineage that has been published to the marketplace (the preview a
--     reader plays before installing). Nobody mints a board by naming a string.
--   * Bounds: integers, 0 ≤ score ≤ game_boards.max_score (per game, default
--     100 000 000, an operator can tighten it or close a flooded board).
--   * Rate: 12 submissions a minute and 300 an hour per player, across games,
--     counted in rate_limit_counters (0100) so it holds on every server.
--   * One row per (game, player): the best all-time score plus the best of the
--     current ISO week, so the table cannot grow with play.
--   * Reads never expose the table: every read is one of the RPCs below, joined
--     to profiles (a deleted account cascades away with its rows) and filtered
--     against profile_blocks in both directions for a signed-in viewer.
--
-- WHAT IS NOT PROTECTED — the game runs on the player's device. Nothing here can
-- tell a real 812 from a forged one: anyone can open devtools (or edit a fork,
-- or call the RPC directly) and post any integer within the bounds. The bounds
-- and the rate cap make a forged score cost something and keep it finite; they
-- do not make it impossible. An abusive entry is removed by an operator (delete
-- the row; set game_boards.max_score / disabled for the game).
--
-- Additive; deploy before or after the app (ctx.scores resolves "unavailable"
-- while these RPCs do not exist).

create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------------
-- Boards: one row per game, created on the first accepted submit.
-- ---------------------------------------------------------------------------
create table if not exists public.game_boards (
  -- Lineage ids and widget ids are uuids; the shape is pinned so a key can never
  -- carry anything but an identifier.
  game_key   text primary key
             constraint game_boards_key_shape check (game_key ~ '^[A-Za-z0-9_-]{6,128}$'),
  max_score  bigint not null default 100000000
             constraint game_boards_max_positive check (max_score > 0),
  -- An operator's off switch for a board that was flooded: reads still work,
  -- submits answer 'closed'.
  disabled   boolean not null default false,
  -- A game the app itself ships (the builder's wait games): anyone signed in may post
  -- to it, with no widget of theirs behind the key. Seeded below, never by a submit.
  builtin    boolean not null default false,
  created_at timestamptz not null default now()
);

-- The five games the app offers while a widget builds (nexow-mobile
-- lib/src/features/widgets/widgets/wait_games, WaitGameKind). Their scores are small
-- counts (dots caught, steps repeated, seconds survived), so the bound is tight.
insert into public.game_boards (game_key, max_score, builtin) values
  ('wait-dots', 10000, true),
  ('wait-simon', 10000, true),
  ('wait-timing', 10000, true),
  ('wait-colors', 10000, true),
  ('wait-dodge', 10000, true)
on conflict (game_key) do update set builtin = true, max_score = excluded.max_score;

alter table public.game_boards enable row level security;
-- No policies: the RPCs below read it as definer, the service role edits it.
revoke all on table public.game_boards from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Scores: the best per (game, player), all-time and this week.
-- ---------------------------------------------------------------------------
create table if not exists public.game_scores (
  game_key     text not null references public.game_boards (game_key) on delete cascade,
  user_id      uuid not null references public.profiles (id) on delete cascade,
  best_score   bigint not null constraint game_scores_best_range check (best_score >= 0),
  best_at      timestamptz not null default now(),
  -- The Monday (UTC) of the week week_best belongs to. A row whose week_start is
  -- not the current week simply has no score this week.
  week_start   date not null,
  week_best    bigint not null constraint game_scores_week_range check (week_best >= 0),
  week_best_at timestamptz not null default now(),
  plays        integer not null default 1,
  updated_at   timestamptz not null default now(),
  primary key (game_key, user_id)
);

-- The two orderings a board is read in. Ties go to whoever got there first.
create index if not exists game_scores_all_time_idx
  on public.game_scores (game_key, best_score desc, best_at);
create index if not exists game_scores_week_idx
  on public.game_scores (game_key, week_start, week_best desc, week_best_at);
-- Account deletion cascades by user_id; the primary key leads with game_key.
create index if not exists game_scores_user_idx
  on public.game_scores (user_id);

alter table public.game_scores enable row level security;
-- No policies at all: the only way in or out is the security-definer RPCs, which
-- apply the game, bounds, rate and visibility rules a raw policy could not.
revoke all on table public.game_scores from anon, authenticated;

-- ---------------------------------------------------------------------------
-- Helpers.
-- ---------------------------------------------------------------------------

/** The current ISO week's Monday, in UTC — the 'week' board's window. */
create or replace function private.game_week_start()
returns date
language sql
stable
set search_path = ''
as $$
  select date_trunc('week', now() at time zone 'utc')::date;
$$;

/** Whether a game key is one this player may post to (see the header). */
create or replace function private.game_key_playable(p_uid uuid, p_game text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.user_docs d
    where d.user_id = p_uid
      and d.collection = 'widget'
      and not d.deleted
      and (d.data -> 'lineage' ->> 'id' = p_game or d.doc_id = p_game)
  ) or exists (
    select 1 from public.marketplace_assets a where a.lineage_id = p_game
  ) or exists (
    select 1 from public.game_boards b where b.game_key = p_game and b.builtin
  );
$$;

revoke all on function private.game_key_playable(uuid, text) from public;

/** Everyone hidden from this viewer's boards: blocks, in both directions. A
 *  short array computed once per read, so the board scans stay index-only. */
create or replace function private.game_hidden_players(p_viewer uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(array_agg(x.id), '{}'::uuid[])
  from (
    select b.blocked_id as id from public.profile_blocks b where b.blocker_id = p_viewer
    union
    select b.blocker_id from public.profile_blocks b where b.blocked_id = p_viewer
  ) x
  where p_viewer is not null;
$$;

revoke all on function private.game_hidden_players(uuid) from public;

/**
 * The board in ONE read: the top N, the viewer's own place and the number of
 * players, for the 'all' or 'week' period. Rank is competition rank (1, 2, 2, 4)
 * over the rows this viewer can see, so the top list and "you are #N of M" agree.
 */
create or replace function private.game_board(p_viewer uuid, p_game text, p_period text, p_limit integer)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_week  date    := private.game_week_start();
  v_week_only boolean := p_period = 'week';
  v_limit integer := least(greatest(coalesce(p_limit, 10), 1), 50);
  v_total integer;
  v_top   jsonb;
  v_me    jsonb;
  v_mine  bigint;
  v_mine_at timestamptz;
  v_hidden uuid[] := private.game_hidden_players(p_viewer);
begin
  with rows as (
    select s.user_id,
           case when v_week_only then s.week_best else s.best_score end as score,
           case when v_week_only then s.week_best_at else s.best_at end as at
    from public.game_scores s
    where s.game_key = p_game
      and (not v_week_only or s.week_start = v_week)
      and not (s.user_id = any (v_hidden))
  )
  select count(*)::integer into v_total from rows;

  select coalesce(jsonb_agg(entry order by (entry ->> 'rank')::integer, entry ->> 'at'), '[]'::jsonb)
  into v_top
  from (
    select jsonb_build_object(
             'rank', rank() over (order by r.score desc),
             'userId', r.user_id,
             'username', p.username,
             'name', p.display_name,
             'avatarUrl', p.avatar_url,
             'score', r.score,
             'at', r.at
           ) as entry
    from (
      select s.user_id,
             case when v_week_only then s.week_best else s.best_score end as score,
             case when v_week_only then s.week_best_at else s.best_at end as at
      from public.game_scores s
      where s.game_key = p_game
        and (not v_week_only or s.week_start = v_week)
        and not (s.user_id = any (v_hidden))
      order by score desc, at asc
      limit v_limit
    ) r
    join public.profiles p on p.id = r.user_id
  ) ranked;

  if p_viewer is not null then
    select case when v_week_only then s.week_best else s.best_score end,
           case when v_week_only then s.week_best_at else s.best_at end
    into v_mine, v_mine_at
    from public.game_scores s
    where s.game_key = p_game
      and s.user_id = p_viewer
      and (not v_week_only or s.week_start = v_week);

    if v_mine is null then
      v_me := jsonb_build_object('rank', null, 'best', null, 'at', null, 'total', v_total);
    else
      v_me := jsonb_build_object(
        'rank', 1 + (
          select count(*)
          from public.game_scores s
          where s.game_key = p_game
            and (not v_week_only or s.week_start = v_week)
            and (case when v_week_only then s.week_best else s.best_score end) > v_mine
            and not (s.user_id = any (v_hidden))
        ),
        'best', v_mine,
        'at', v_mine_at,
        'total', v_total
      );
    end if;
  end if;

  return jsonb_build_object(
    'period', case when v_week_only then 'week' else 'all' end,
    'total', v_total,
    'top', v_top,
    'me', v_me
  );
end;
$$;

revoke all on function private.game_board(uuid, text, text, integer) from public;

-- ---------------------------------------------------------------------------
-- The RPCs.
-- ---------------------------------------------------------------------------

/**
 * Record a finished game's score for the CALLER. Expected refusals are answers,
 * not errors — `{ ok: false, reason }` with reason one of signed_out, invalid,
 * unknown_game, rate_limited, out_of_bounds, closed — so a client can tell "drop
 * it" (invalid/unknown/out of bounds/closed) from "try later" (rate_limited).
 * On success: `{ ok: true, improved, best, weekBest, rank, total }`.
 */
create or replace function public.submit_game_score(p_game text, p_score numeric)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid   uuid := (select auth.uid());
  v_game  text := btrim(coalesce(p_game, ''));
  v_week  date := private.game_week_start();
  v_board public.game_boards%rowtype;
  v_score bigint;
  v_prev  bigint;
  v_best  bigint;
  v_week_best bigint;
  v_allowed boolean;
  v_board_json jsonb;
begin
  if v_uid is null then
    return jsonb_build_object('ok', false, 'reason', 'signed_out');
  end if;
  if v_game !~ '^[A-Za-z0-9_-]{6,128}$' then
    return jsonb_build_object('ok', false, 'reason', 'unknown_game');
  end if;
  if p_score is null or p_score <> trunc(p_score) or p_score < 0 or p_score > 9007199254740991 then
    return jsonb_build_object('ok', false, 'reason', 'invalid');
  end if;
  v_score := p_score::bigint;

  -- Counted before the game lookup, so a flood costs one counter upsert a call.
  select r.allowed into v_allowed from public.hit_rate_limit('game-score:m:' || v_uid::text, 12, 60000) r;
  if not v_allowed then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;
  select r.allowed into v_allowed from public.hit_rate_limit('game-score:h:' || v_uid::text, 300, 3600000) r;
  if not v_allowed then
    return jsonb_build_object('ok', false, 'reason', 'rate_limited');
  end if;

  if not private.game_key_playable(v_uid, v_game) then
    return jsonb_build_object('ok', false, 'reason', 'unknown_game');
  end if;

  insert into public.game_boards (game_key) values (v_game) on conflict (game_key) do nothing;
  select * into v_board from public.game_boards where game_key = v_game;
  if v_board.disabled then
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;
  if v_score > v_board.max_score then
    return jsonb_build_object('ok', false, 'reason', 'out_of_bounds', 'max', v_board.max_score);
  end if;

  select s.best_score into v_prev
  from public.game_scores s where s.game_key = v_game and s.user_id = v_uid;

  insert into public.game_scores as s
    (game_key, user_id, best_score, best_at, week_start, week_best, week_best_at)
  values (v_game, v_uid, v_score, now(), v_week, v_score, now())
  on conflict (game_key, user_id) do update set
    best_score   = greatest(s.best_score, excluded.best_score),
    best_at      = case when excluded.best_score > s.best_score then now() else s.best_at end,
    week_best    = case
                     when s.week_start <> excluded.week_start then excluded.week_best
                     else greatest(s.week_best, excluded.week_best)
                   end,
    week_best_at = case
                     when s.week_start <> excluded.week_start or excluded.week_best > s.week_best then now()
                     else s.week_best_at
                   end,
    week_start   = excluded.week_start,
    plays        = s.plays + 1,
    updated_at   = now()
  returning s.best_score, s.week_best into v_best, v_week_best;

  v_board_json := private.game_board(v_uid, v_game, 'all', 1);

  return jsonb_build_object(
    'ok', true,
    'improved', v_prev is null or v_score > v_prev,
    'best', v_best,
    'weekBest', v_week_best,
    'rank', v_board_json -> 'me' -> 'rank',
    'total', v_board_json -> 'total'
  );
end;
$$;

revoke all on function public.submit_game_score(text, numeric) from public, anon;
grant execute on function public.submit_game_score(text, numeric) to authenticated;

/**
 * The whole board in one call — what clients use: `{ period, total, top, me }`.
 * Readable signed out (a public preview renders the board; `me` is null then).
 */
create or replace function public.game_scores_board(p_game text, p_period text default 'all', p_limit integer default 10)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_game text := btrim(coalesce(p_game, ''));
  v_period text := case when p_period = 'week' then 'week' else 'all' end;
begin
  if v_game !~ '^[A-Za-z0-9_-]{6,128}$' then
    return jsonb_build_object('period', v_period, 'total', 0, 'top', '[]'::jsonb, 'me', null);
  end if;
  return private.game_board((select auth.uid()), v_game, v_period, p_limit);
end;
$$;

revoke all on function public.game_scores_board(text, text, integer) from public;
grant execute on function public.game_scores_board(text, text, integer) to anon, authenticated;

/** The top N alone, as rows (`ctx.scores.top`). */
create or replace function public.game_scores_top(p_game text, p_period text default 'all', p_limit integer default 10)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.game_scores_board(p_game, p_period, p_limit) -> 'top';
$$;

revoke all on function public.game_scores_top(text, text, integer) from public;
grant execute on function public.game_scores_top(text, text, integer) to anon, authenticated;

/** The caller's own place alone (`ctx.scores.me`): `{ rank, best, at, total }`,
 *  rank/best null when they have not played; null when signed out. */
create or replace function public.game_scores_me(p_game text, p_period text default 'all')
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select public.game_scores_board(p_game, p_period, 1) -> 'me';
$$;

revoke all on function public.game_scores_me(text, text) from public, anon;
grant execute on function public.game_scores_me(text, text) to authenticated;
