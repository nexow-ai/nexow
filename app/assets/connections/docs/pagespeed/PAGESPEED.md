# PageSpeed Insights

Speed and Lighthouse scores of any site (performance, SEO, accessibility). Official API of pagespeed.web.dev.

**Keyed, read-only.** The user connects their own PageSpeed Insights credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'pagespeed', path, params })` — `path` is the REST path on `https://www.googleapis.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/pagespeedonline/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `audit` — Lighthouse scores and real-user Core Web Vitals.

```
GET /pagespeedonline/v5/runPagespeed?url={url}&strategy={strategy}&category=PERFORMANCE&category=SEO&category=ACCESSIBILITY&category=BEST_PRACTICES&fields=lighthouseResult/categories/*/score,loadingExperience/overall_category,loadingExperience/metrics
```

- `url` (required) — Full URL. e.g. `https://example.com`
- `strategy` (default `mobile`) — mobile or desktop. e.g. `mobile`

```js
const data = await ctx.data.venueGet({ provider: 'pagespeed', path: '/pagespeedonline/v5/runPagespeed', params: { url: 'https://example.com', strategy: 'mobile', category: 'BEST_PRACTICES', fields: 'lighthouseResult/categories/*/score,loadingExperience/overall_category,loadingExperience/metrics' } })
```

## Notes

- Credentials: API key. Get them at https://developers.google.com/speed/docs/insights/v5/get-started#APIKey
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
