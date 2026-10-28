# Grok

xAI's Grok models — chat and reasoning with real-time knowledge, plus image
generation — through the xAI API at `api.x.ai`. The API is OpenAI-compatible.

## Auth

- **API key** from `console.x.ai` (starts with `xai-`).
- When you add it, Nexow checks the key by listing the models it can reach
  (`GET /v1/models`, free). The check runs through Nexow's server, which
  forwards the key to xAI once and stores nothing.

## Storage

Saved like every other connection: sealed on this device, and in your account's
encrypted vault when cloud sync is on.

## What it is used for

- **Widget backends** can run completions on this key with
  `ctx.ai.chat({ provider: 'xai', model: 'grok-4', messages })`, once the
  app lists `'xai'` in `app.json` → `permissions.ai.providers`. The call runs on
  Nexow's server with your key — so it needs cloud sync on (a key kept in
  privacy mode never leaves this browser) — costs no Nexow credits (it bills your account
  with the provider), takes text messages only, and is capped per deployment
  per hour so a public route cannot drain your account.
- **Builds, wires and the Copilot** can run on Grok: in private
  mode, pick it under Connectors → AI → Claude → *Build with* and choose a
  model. Builds then call Grok's Anthropic-compatible API straight from this
  browser with this key. Claude stays the default and the best-tuned option —
  without it, builds skip extended thinking, web search and prompt caching.
- Widget code never sees the key — it is not exposed to `ctx.data`, and a
  backend only gets the model's reply. (This is the AI connector; the **X** connector on the Socials tab is the social network.)
