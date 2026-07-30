-- Board tiles can span the full width of the grid.
--
-- 0070 shipped the span grid with a two-track cap per axis, which left the
-- largest a tile could ever be at 2/3 of the board's width — "make this as big
-- as it goes" had no answer. The grid is three columns, so three tracks per
-- axis is the real maximum; the client snaps and clamps to the same bound.
--
-- Widening a CHECK constraint can never invalidate a stored row (every existing
-- 1 or 2 still passes), so this is a straight replace with no backfill.

alter table public.profile_board_items
  drop constraint if exists profile_board_items_span_x;
alter table public.profile_board_items
  drop constraint if exists profile_board_items_span_y;

alter table public.profile_board_items
  add constraint profile_board_items_span_x check (span_x between 1 and 3);
alter table public.profile_board_items
  add constraint profile_board_items_span_y check (span_y between 1 and 3);
