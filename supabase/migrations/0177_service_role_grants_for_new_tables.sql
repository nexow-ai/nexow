-- 0174 and 0176 created tables without granting the service role anything. This project
-- grants explicitly (no default privileges; see 0171's "grant ... to service_role"), so
-- the server code that runs as service_role could not even read them: the nexow:replies
-- sweep never saw its queue, and every @nexow mention stayed "queued" forever.
--
-- Also lets the replies worker read blocks (it refuses to answer a blocked requester and
-- reads profile_blocks to know). Additive and idempotent; no client role changes.

grant select, insert, update, delete on table public.nexow_replies to service_role;
grant select, insert, update, delete on table public.game_boards to service_role;
grant select, insert, update, delete on table public.game_scores to service_role;
grant select on table public.profile_blocks to service_role;
