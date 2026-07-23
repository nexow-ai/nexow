-- Data backfill: discovery metadata (description/category/tags) for widget
-- posts published before the metadata feature existed. Values were generated
-- by the same model + system prompt as server/api/widgets/meta.post.ts and
-- passed through the same sanitizer. Guarded so republished posts that
-- gained real metadata in the meantime are left untouched.

update public.profile_posts
  set artifact = artifact || '{"description":"Displays the current EUR/USD exchange rate with real-time price updates.","category":"markets","tags":["forex","eur","usd","exchange-rate","price"]}'::jsonb
  where id = 'e1bab88f-689f-46cd-93b9-2936903164ca' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays the current Bitcoin price in real-time.","category":"markets","tags":["bitcoin","price","btc","crypto","realtime"]}'::jsonb
  where id = '262c5004-6450-4181-9bc3-e04db8fac3f6' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays a comprehensive list of trading instruments with their key details and market information.","category":"trading","tags":["instruments","list","symbols","market-data","reference"]}'::jsonb
  where id = '613a7486-84d4-429f-817a-40479de4d2ca' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"A memory matching game that persists your progress across multiple sessions.","category":"fun","tags":["game","memory","persistent","session","cards"]}'::jsonb
  where id = '86b56073-e42f-4225-b970-0aee1f1ec3a8' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"A widget that displays an image file.","category":"other","tags":["image","display","visual","media"]}'::jsonb
  where id = '7a4dc211-beab-45a9-9f4a-cbebd75bfc86' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays a random motivational quote or inspirational message to brighten your day.","category":"fun","tags":["quotes","motivation","daily","inspiration","random"]}'::jsonb
  where id = '4bad833a-464a-4710-abfa-492d36e9173a' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Track and monitor your daily habits to build consistency and visualize progress over time.","category":"productivity","tags":["habits","tracking","progress","daily","goals"]}'::jsonb
  where id = '51481309-7932-4f80-9152-83fa5e055934' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays key information and statistics about the 2026 FIFA World Cup tournament.","category":"fun","tags":["world-cup","soccer","2026","tournament","sports"]}'::jsonb
  where id = '53ef846e-2da0-40f8-bbd3-15914b2b06fd' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays real-time Bitcoin to USD trading price and data from Binance exchange.","category":"trading","tags":["btc","usd","binance","price","crypto"]}'::jsonb
  where id = '82ba678f-abda-4b06-9e1a-29c06470959e' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays real-time BTC/USD price data and trading information from Binance exchange.","category":"markets","tags":["btc","usd","binance","price","crypto"]}'::jsonb
  where id = '0446c883-b7b3-4e44-a432-7730e683601f' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays a visual heatmap of cryptocurrency market movements and performance across different assets and timeframes.","category":"markets","tags":["crypto","heatmap","visualization","performance","market-overview"]}'::jsonb
  where id = '87ef4d80-84e1-4561-99b0-f2b8987ea9eb' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays information and overview details about the upcoming FIFA World Cup 2026 tournament.","category":"fun","tags":["world-cup","football","sports","2026","tournament","schedule"]}'::jsonb
  where id = '7e7a22fd-1ff8-4174-8698-3589df7d7db6' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"A playable tic-tac-toe game where you can compete against an opponent in this classic 3x3 grid strategy game.","category":"fun","tags":["tic-tac-toe","game","play","strategy","board"]}'::jsonb
  where id = '269844a5-a0ba-4a53-818d-b66e8c730e9f' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays an overview of the 2026 FIFA World Cup including teams, groups, schedules, and tournament information.","category":"fun","tags":["world-cup","2026","soccer","tournament","schedule","teams"]}'::jsonb
  where id = 'ce58c7f7-3377-4698-b121-2a67a62db7ca' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays information and overview details about the FIFA World Cup 2026 tournament.","category":"fun","tags":["world-cup","2026","soccer","tournament","sports"]}'::jsonb
  where id = '392ecd27-022e-40b9-9414-b16be4092b5e' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Real-time BTC/USD price display from Binance with current quote and market data.","category":"markets","tags":["btc","usd","binance","price","cryptocurrency"]}'::jsonb
  where id = '48061a57-e752-4735-a1b1-e5afc76d0a47' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays a chart of the most popular forex instruments with their current prices and performance metrics.","category":"markets","tags":["forex","fx","instruments","chart","prices","performance"]}'::jsonb
  where id = '90c36f88-0c67-46f8-8994-be39771ed4ec' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays current time across multiple worldwide time zones.","category":"utilities","tags":["clock","timezone","time","worldwide","display"]}'::jsonb
  where id = '48da3d36-a7cc-40f9-9359-7de3bc8f32ad' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays Bitcoin price movements as an interactive candlestick chart showing open, high, low, and close values.","category":"markets","tags":["btc","candlestick","price","chart","ohlc"]}'::jsonb
  where id = 'df88fee1-428d-448e-b756-152a23776af9' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
update public.profile_posts
  set artifact = artifact || '{"description":"Displays an animated indicator showing whether US options trading market is currently open or closed.","category":"markets","tags":["options","market-hours","animation","us-markets","status"]}'::jsonb
  where id = 'dd5a4cb7-ce04-475b-9f08-21ee2bc649cf' and kind = 'widget' and artifact is not null and artifact->>'category' is null;
