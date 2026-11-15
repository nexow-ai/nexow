-- Bound the sibling lookup by post AND parent, so a quiet branch does not
-- scan the rest of a very active post to find its last ten replies.
create index if not exists profile_post_comments_context_idx
on public.profile_post_comments(post_id, parent_id, created_at desc, id desc);
