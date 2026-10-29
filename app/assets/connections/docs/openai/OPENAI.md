# OpenAI

GPT models for chat, reasoning and code, plus image (GPT Image) and video (Sora)
generation, through the OpenAI API at `api.openai.com`.

## Auth

- **API key** from `platform.openai.com` → *API keys* (starts with `sk-`).
- When you add it, Nexow checks the key by listing the models it can reach
  (`GET /v1/models`, which costs nothing). The check runs through Nexow's server,
  which forwards the key to OpenAI once and stores nothing.

## Storage

Saved like every other connection: sealed on this device, and in your account's
encrypted vault when cloud sync is on. Remove it from the list above at any time.

## What it is used for

- **Widget backends** can run completions on this key with
  `ctx.ai.chat({ provider: 'openai', model: 'gpt-4.1-mini', messages })`, once the
  app lists `'openai'` in `app.json` → `permissions.ai.providers`. The call runs on
  Nexow's server with your key — so it needs cloud sync on (a key kept in
  privacy mode never leaves this browser) — costs no Nexow credits (it bills your account
  with the provider), takes text messages only, and is capped per deployment
  per hour so a public route cannot drain your account.
- **Builds, wires and the Copilot** run on Claude by default. OpenAI has no
  Anthropic-compatible API a browser can call, so to build with OpenAI models,
  connect OpenRouter and pick one of its OpenAI models under Connectors → AI →
  Claude → *Build with*.
- Widget code never sees the key — it is not exposed to `ctx.data`, and a
  backend only gets the model's reply.
