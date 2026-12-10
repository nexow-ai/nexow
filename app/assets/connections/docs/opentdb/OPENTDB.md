# Open Trivia DB

Trivia questions to play with Jarvis. Official API of opentdb.com.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `questions` — Random trivia questions (multiple choice).

```
GET https://opentdb.com/api.php?amount={amount}&type=multiple
```

- `amount` (default `5`) — How many. e.g. `5`

```js
const res = await ctx.data.http({ url: `https://opentdb.com/api.php?amount=${encodeURIComponent('5')}&type=multiple`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
{
 "response_code": 0,
 "results": [
  {
   "type": "multiple",
   "difficulty": "easy",
   "category": "Entertainment: Video Games",
   "question": "What is the main ship used by Commander Shepard in the Ma…",
   "correct_answer": "Normandy",
   "incorrect_answers": [
    "…"
   ]
  }
 ]
}
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
