-- widget_room_put already returns false for a null auth.uid(); make that a hard permission error.
revoke execute on function public.widget_room_put(text, text, jsonb) from public, anon;
grant execute on function public.widget_room_put(text, text, jsonb) to authenticated, service_role;
