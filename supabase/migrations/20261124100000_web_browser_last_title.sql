-- The web-session history (the "Insert website" form lists a user's past cloud
-- browsers to reopen or locate): each widget's row also keeps the title of the page
-- it was last on, noted by /api/embeds/web/release next to `last_url`.
--
-- Nullable and only ever written on release, never read by the open path, so the
-- routes keep working while this lags a deploy — the history just shows hosts.

alter table public.web_browser_sessions
  add column if not exists last_title text
    check (last_title is null or char_length(last_title) <= 300);
