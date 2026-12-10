# Stack Overflow

Programming questions and answers. Official API of stackoverflow.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `search` — Search Stack Overflow questions (title, score, answered, link).

```
GET https://api.stackexchange.com/2.3/search/advanced?q={query}&site=stackoverflow&order=desc&sort=relevance&pagesize=8
```

- `query` (required) — Search text. e.g. `vue keep-alive`

```js
const res = await ctx.data.http({ url: `https://api.stackexchange.com/2.3/search/advanced?q=${encodeURIComponent('vue keep-alive')}&site=stackoverflow&order=desc&sort=relevance&pagesize=8`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "items": [
  {
   "tags": [
    "…"
   ],
   "owner": {
    "account_id": "…",
    "reputation": "…",
    "user_id": "…",
    "user_type": "…",
    "profile_image": "…",
    "display_name": "…",
    "link": "…"
   },
   "is_answered": true,
   "view_count": 7039,
   "accepted_answer_id": 59209654,
   "answer_count": 2,
   "score": 3,
   "last_activity_date": 1617729961,
   "creation_date": 1524652082,
   "question_id": 50019923,
   "content_license": "CC BY-SA 3.0",
   "link": "https://stackoverflow.com/questions/50019923/vue-keep-ali…",
   "title": "vue Keep-alive not working"
  }
 ],
 "has_more": true,
 "quota_max": 300,
 "quota_remaining": 293
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
