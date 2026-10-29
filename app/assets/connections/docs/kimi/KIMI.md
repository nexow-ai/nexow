# Kimi

Moonshot AI's Kimi models — long-context chat, coding and agentic tool use —
through an OpenAI-compatible API at `api.moonshot.ai`.

## Auth

- **API key** from the Moonshot (Kimi) platform console → *API keys*
  (starts with `sk-`). Keys from the international platform are expected; keys
  issued by the mainland-China platform (`api.moonshot.cn`) are not checked here.
- When you add it, Nexow checks the key by listing the models it can reach
  (`GET /v1/models`, free). The check runs through Nexow's server, which
  forwards the key to Moonshot once and stores nothing.

## Storage

Saved like every other connection: sealed on this device, and in your account's
encrypted vault when cloud sync is on.

## What it is used for

- **Widget backends** can run completions on this key with
  `ctx.ai.chat({ provider: 'kimi', model: 'kimi-k2-0905-preview', messages })`, once the
  app lists `'kimi'` in `app.json` → `permissions.ai.providers`. The call runs on
  Nexow's server with your key — so it needs cloud sync on (a key kept in
  privacy mode never leaves this browser) — costs no Nexow credits (it bills your account
  with the provider), takes text messages only, and is capped per deployment
  per hour so a public route cannot drain your account.
- **Builds, wires and the Copilot** run on Claude by default. Kimi has no
  Anthropic-compatible API a browser can call, so to build with Kimi models,
  connect OpenRouter and pick one of its Kimi models under Connectors → AI →
  Claude → *Build with*.
- Widget code never sees the key — it is not exposed to `ctx.data`, and a
  backend only gets the model's reply.
