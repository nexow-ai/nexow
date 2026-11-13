-- Give the widget icon sanitizer back to the roles that read widget posts.
--
-- 0159 revoked public.sanitize_widget_icon from public, anon and authenticated, as a
-- pure helper nothing outside its own definer triggers called. 0192 then made
-- public.sanitize_widget_artifact carry the head's icon through it. That function is
-- SECURITY INVOKER, and so are its readers (community_feed, the trending lists,
-- post views, comment widgets…). From 0192 on, every page holding a widget post
-- failed for every viewer with "permission denied for function sanitize_widget_icon",
-- service_role included (the revoke from public took its default away too).
--
-- The function is immutable and touches no table: it only reduces a jsonb to the
-- icon contract's keys. Granting it is the narrow fix; making the artifact
-- sanitizer SECURITY DEFINER would widen far more than it repairs.

grant execute on function public.sanitize_widget_icon(jsonb) to anon, authenticated, service_role;
