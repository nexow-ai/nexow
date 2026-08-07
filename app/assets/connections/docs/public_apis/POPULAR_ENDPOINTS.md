# Popular keyless endpoints — verified quick reference

The most-requested keyless https APIs with their REAL endpoints and response shapes, so
common asks work on the first try. Everything here is callable via `ctx.data.http({ url })`
with no credential. When a request falls outside this list, browse the category docs and
derive the endpoint from the API's documentation — then **verify with probe_url before
shipping**. Community APIs move; when in doubt, probe even these.

**These topics have DEDICATED venues — prefer them over anything here:** weather/air
quality (open_meteo), FX reference rates (frankfurter), country statistics (world_bank),
earthquakes (usgs_earthquake), encyclopedia (wikipedia), public holidays (nager_date),
geocoding (nominatim), flights (opensky), plus every market/crypto venue for price data.

## Crypto & finance

- **CoinGecko** — spot prices/market data without an exchange venue:
  `https://api.coingecko.com/api/v3/simple/price?ids=bitcoin,ethereum&vs_currencies=usd`
  → `{ bitcoin: { usd: 67421 } }`. Markets table:
  `https://api.coingecko.com/api/v3/coins/markets?vs_currency=usd&per_page=20` → array of
  `{ id, symbol, name, image, current_price, market_cap, price_change_percentage_24h }`.
  Strict public rate limit (~10–30 req/min shared) — `cacheSeconds: 60`+, never per-second
  polling; prefer a crypto venue's candles for charts.

## Countries, places, time

- **REST Countries is GONE from the keyless world — do not use it.** Every
  `restcountries.com/v1…v4` path (including the `/v3.1/...` form you likely know) now
  answers a deprecation error, and the replacement API requires an account/API key
  (verified 2026-08). For country content compose keyless sources instead: facts/summary →
  the `wikipedia` venue; statistics (population, GDP…) → the `world_bank` venue; names+codes
  → `https://flagcdn.com/en/codes.json` (→ `{ "es": "Spain", … }`); flag images →
  `https://flagcdn.com/w320/<code>.png` via ctx.image() (w20…w2560 widths — stable, keyless).
- **TimeAPI.io** — `https://timeapi.io/api/Time/current/zone?timeZone=Europe/Madrid`
  → `{ dateTime: "2026-08-07T16:15:42.32", timeZone, dayOfWeek, dstActive, hour, minute }`.
  (worldtimeapi.org, the better-known one, has been failing outright — verified 2026-08 —
  so prefer this or plain client-side `Intl.DateTimeFormat` with a timeZone option, which
  needs no API at all.)
- **ipapi.co and every IP-geolocation API** — **DO NOT USE for "where is the viewer"**:
  requests go through the server proxy, so these see the SERVER's IP and return the
  server's location, not the user's. There is no keyless way to geolocate the viewer;
  ask them for a city and geocode via nominatim instead.

## Space

- **Where the ISS at?** — `https://api.wheretheiss.at/v1/satellites/25544`
  → `{ latitude, longitude, altitude, velocity, timestamp }` (timestamp unix seconds).
  Rate limit ~1 req/s — `cacheSeconds: 5`+ when animating a map marker.

## Media, culture, fun

- **TVMaze** — `https://api.tvmaze.com/search/shows?q=succession` → array of
  `{ score, show: { name, premiered, status, rating: { average }, image: { medium }, summary } }`.
  `summary` is HTML; `image` can be null; posters via ctx.image().
- **Open Library** — search `https://openlibrary.org/search.json?q=dune&limit=10`
  → `{ numFound, docs: [{ title, author_name: [..], first_publish_year, cover_i }] }`.
  Cover image: `https://covers.openlibrary.org/b/id/<cover_i>-M.jpg` (via ctx.image()).
- **Art Institute of Chicago** —
  `https://api.artic.edu/api/v1/artworks/search?q=monet&fields=id,title,artist_display,image_id&limit=12`
  → `{ data: [{ id, title, artist_display, image_id }] }`. Image URL is assembled:
  `https://www.artic.edu/iiif/2/<image_id>/full/843,/0/default.jpg` (ctx.image(); image_id
  can be null).
- **TheMealDB** — `https://www.themealdb.com/api/json/v1/1/search.php?s=paella` →
  `{ meals: [ { strMeal, strMealThumb, strInstructions, strIngredient1.. } ] }` —
  **`meals` is null (not []) on no match**. Random: `/api/json/v1/1/random.php`.
  TheCocktailDB is the same shape on `https://www.thecocktaildb.com/api/json/v1/1/`.
- **PokéAPI** — `https://pokeapi.co/api/v2/pokemon/pikachu` → large object
  (`{ name, sprites: { front_default }, stats: [{ base_stat, stat: { name } }], types }`).
  Heavy responses — request one Pokémon at a time and cache hard.
- **Jikan (anime, unofficial MyAnimeList)** — `https://api.jikan.moe/v4/top/anime?limit=10`
  → `{ data: [{ title, score, images: { jpg: { image_url } }, url }] }`. Rate limit ~3 req/s,
  and when MyAnimeList itself is down Jikan answers 504 with a JSON `message` — render that
  state (it happens; verified live).
- **Dog CEO** — `https://dog.ceo/api/breeds/image/random` → `{ message: "<image url>", status: "success" }`
  (message IS the image URL — ctx.image() it). **Cat facts**: `https://catfact.ninja/fact`
  → `{ fact, length }`.
- **Advice Slip** — `https://api.adviceslip.com/advice` → `{ slip: { id, advice } }` —
  aggressively cached upstream; add `cacheSeconds: 0` and a cache-busting param if you
  need a fresh one per click.

## Developer & test data

- **GitHub public API** — `https://api.github.com/repos/<owner>/<repo>` →
  `{ full_name, description, stargazers_count, forks_count, open_issues_count, pushed_at }`.
  Keyless quota is only ~60 req/hr per IP and the proxy IP is SHARED — one repo card is
  fine with `cacheSeconds: 300`, a polling dashboard of many repos will hit 403s
  (`status` 403 + `x-ratelimit` message body); render that state.
- **RandomUser** — `https://randomuser.me/api/?results=5` → `{ results: [{ name: { first, last },
  email, picture: { medium }, location: { city, country } }] }` — fake people for mock UIs.
- **JSONPlaceholder** — `https://jsonplaceholder.typicode.com/todos?_limit=10` → array of
  `{ id, title, completed }` — canonical placeholder rows for a layout before real data.

## Rules of thumb

- Prefer a venue → then this list → then the category docs + probe_url. Never ship a URL
  from memory that is on none of these paths.
- Every one of these is someone else's free service: set `cacheSeconds` generously, poll
  only what genuinely changes, and render the non-2xx `status` case as a real message.
