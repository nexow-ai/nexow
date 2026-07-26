-- Data backfill: connector ids for widget posts published before connector
-- capture existed, from the same static code scan the app runs author-side
-- (app/connections/scanWidgetCode.ts). Guarded so posts that gained real
-- connectors in the meantime are left untouched.

update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["polymarket"]'::jsonb)
  where id = '53ef846e-2da0-40f8-bbd3-15914b2b06fd' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["binance"]'::jsonb)
  where id = '82ba678f-abda-4b06-9e1a-29c06470959e' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["oanda"]'::jsonb)
  where id = '90c36f88-0c67-46f8-8994-be39771ed4ec' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["binance"]'::jsonb)
  where id = '0446c883-b7b3-4e44-a432-7730e683601f' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["binance"]'::jsonb)
  where id = '87ef4d80-84e1-4561-99b0-f2b8987ea9eb' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["polymarket"]'::jsonb)
  where id = '7e7a22fd-1ff8-4174-8698-3589df7d7db6' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["polymarket"]'::jsonb)
  where id = 'ce58c7f7-3377-4698-b121-2a67a62db7ca' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
update public.profile_posts
  set artifact = jsonb_set(artifact, '{connectors}', '["binance"]'::jsonb)
  where id = '48061a57-e752-4735-a1b1-e5afc76d0a47' and kind = 'widget' and artifact is not null
    and jsonb_array_length(coalesce(artifact->'connectors', '[]'::jsonb)) = 0;
