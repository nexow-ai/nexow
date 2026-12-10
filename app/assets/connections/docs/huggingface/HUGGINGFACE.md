# Hugging Face

Open AI models and datasets. Official API of huggingface.co.

**Keyless** — an **OPEN-DATA** venue: no connection needed. Read it with `ctx.data.http({ url })` (the host performs the request; the widget sandbox cannot reach the host directly).

## Endpoints

### `models` — Search models, most downloaded first.

```
GET https://huggingface.co/api/models?search={query}&limit=10&sort=downloads
```

- `query` (required) — Search text. e.g. `whisper`

```js
const res = await ctx.data.http({ url: `https://huggingface.co/api/models?search=${encodeURIComponent('whisper')}&limit=10&sort=downloads`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "_id": "65dee9413aec0530562b4f09",
  "id": "argmaxinc/whisperkit-coreml",
  "likes": 220,
  "private": false,
  "downloads": 104331280,
  "tags": [
   "whisperkit"
  ],
  "pipeline_tag": "automatic-speech-recognition",
  "library_name": "whisperkit",
  "createdAt": "2024-02-28T08:05:21.000Z",
  "modelId": "argmaxinc/whisperkit-coreml"
 }
]
```

### `datasets` — Search datasets.

```
GET https://huggingface.co/api/datasets?search={query}&limit=10&sort=downloads
```

- `query` (required) — Search text. e.g. `spanish`

```js
const res = await ctx.data.http({ url: `https://huggingface.co/api/datasets?search=${encodeURIComponent('spanish')}&limit=10&sort=downloads`, cacheSeconds: 120 })
// res.status (non-2xx is returned, not thrown), res.data
```

Response (live sample, 2026-12-10, values truncated):

```json
[
 {
  "_id": "6771f077c2ad22bd99954793",
  "id": "Darito/spanish_spear_phishing",
  "author": "Darito",
  "disabled": false,
  "gated": false,
  "lastModified": "2024-12-30T01:31:05.000Z",
  "likes": 2,
  "private": false,
  "sha": "89e27caff5a2c0d06f618ec372bead3758051099",
  "description": "Dataset traducido del inglés al español mediante gpt4o mi…",
  "downloads": 3199,
  "tags": [
   "language:es"
  ],
  "createdAt": "2024-12-30T00:59:35.000Z",
  "key": ""
 }
]
```

## Notes

- Non-2xx answers are returned (`res.status`), not thrown: render a clear empty/error state.
- Public and free: poll gently (minutes, not seconds) and keep `cacheSeconds`.
