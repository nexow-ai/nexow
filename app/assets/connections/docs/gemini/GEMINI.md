# Gemini

Google's Gemini models through the Gemini API (Google AI Studio): long-context
chat and reasoning, native image generation, and Veo video — served from
`generativelanguage.googleapis.com`.

## Auth

- **API key** from `aistudio.google.com` → *Get API key* (starts with `AIza`).
- When you add it, Nexow checks the key by listing the models it can reach
  (`GET /v1beta/models`, free). The check runs through Nexow's server, which
  forwards the key to Google once and stores nothing.

## Storage

Saved like every other connection: sealed on this device, and in your account's
encrypted vault when cloud sync is on.

## What it is used for

- **Widget backends** can run completions on this key with
  `ctx.ai.chat({ provider: 'gemini', model: 'gemini-2.5-flash', messages })`, once the
  app lists `'gemini'` in `app.json` → `permissions.ai.providers`. The call runs on
  Nexow's server with your key — so it needs cloud sync on (a key kept in
  privacy mode never leaves this browser) — costs no Nexow credits (it bills your account
  with the provider), takes text messages only, and is capped per deployment
  per hour so a public route cannot drain your account.
- **Builds, wires and the Copilot** run on Claude by default. Gemini has no
  Anthropic-compatible API a browser can call, so to build with Gemini models,
  connect OpenRouter and pick one of its Gemini models under Connectors → AI →
  Claude → *Build with*.
- Widget code never sees the key — it is not exposed to `ctx.data`, and a
  backend only gets the model's reply.
