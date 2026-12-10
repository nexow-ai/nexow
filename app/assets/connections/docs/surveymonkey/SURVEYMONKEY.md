# SurveyMonkey

SurveyMonkey surveys and responses. Official API of surveymonkey.com.

**Keyed, read-only.** The user connects their own SurveyMonkey credentials; Nexow's server attaches them, so widget code never sees a key. Read with `ctx.data.venueGet({ provider: 'surveymonkey', path, params })` — `path` is the REST path on `https://api.surveymonkey.com`, `params` the query string. `history()` / `subscribe()` throw.

Allowed: GET `/v3/`…. Anything else is refused by the proxy (no writes).

## Endpoints

### `surveys` — Surveys.

```
GET /v3/surveys?per_page=20
```

```js
const data = await ctx.data.venueGet({ provider: 'surveymonkey', path: '/v3/surveys', params: { per_page: '20' } })
```

### `responses` — Responses of a survey.

```
GET /v3/surveys/{survey_id}/responses/bulk?per_page=25
```

- `survey_id` (required) — Survey id. e.g. `123456789`

```js
const data = await ctx.data.venueGet({ provider: 'surveymonkey', path: '/v3/surveys/123456789/responses/bulk', params: { per_page: '25' } })
```

## Notes

- Credentials: API key. Get them at https://developer.surveymonkey.com/apps/
- A 401/403 means the key is wrong or lacks the scope; the error says so. Show it rather than an empty widget.
