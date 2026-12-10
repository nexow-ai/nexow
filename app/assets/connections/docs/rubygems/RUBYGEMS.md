# RubyGems

Search Ruby gems on rubygems.org. Official API of rubygems.org.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search gems.

```
GET https://rubygems.org/api/v1/search.json?query={query}
```

- `query` (required) — Search text. e.g. `rails`

```js
const res = await ctx.data.http({ url: `https://rubygems.org/api/v1/search.json?query=${encodeURIComponent('rails')}`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "documentation_uri": "https://api.rubyonrails.org/v8.1.4.1/",
  "metadata": {
   "documentation_uri": "https://api.rubyonrails.org/v8.1.4.1/",
   "bug_tracker_uri": "https://github.com/rails/rails/issues",
   "mailing_list_uri": "https://discuss.rubyonrails.org/c/rubyonrails-talk",
   "rubygems_mfa_required": "true",
   "changelog_uri": "https://github.com/rails/rails/releases/tag/v8.1.4.1",
   "source_code_uri": "https://github.com/rails/rails/tree/v8.1.4.1"
  },
  "homepage_uri": "https://rubyonrails.org",
  "funding_uri": null,
  "bug_tracker_uri": "https://github.com/rails/rails/issues",
  "project_uri": "https://rubygems.org/gems/rails",
  "version": "8.1.4.1",
  "sha": "365c3a0ad2713bd6e60628e5e826622d4ca8dee60b5a7e560e9b20844…",
  "platform": "ruby",
  "changelog_uri": "https://github.com/rails/rails/releases/tag/v8.1.4.1",
  "source_code_uri": "https://github.com/rails/rai
…
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
