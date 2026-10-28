# Higgsfield

Generative image and video platform for creators: cinematic image-to-video,
camera-motion presets, and Higgsfield's own Soul image model, through the
Higgsfield Cloud API at `api.higgsfield.ai`. Generation is asynchronous — a
request is queued, then polled until the image or clip is ready.

## Auth

- A Higgsfield credential is **two parts**: an **API key ID** and an **API key
  secret**, both created at `cloud.higgsfield.ai` → *API keys*. The secret is
  shown once — copy it when you create the key.
- They are sent together as `Authorization: Key <id>:<secret>`.
- When you add them, Nexow checks the pair with a free status lookup (no
  generation, no credits spent). The check runs through Nexow's server, which
  forwards the credential to Higgsfield once and stores nothing. Higgsfield
  advises against calling its API from browser code, which is why the check is
  never made from this page.

## Storage

Saved like every other connection: sealed on this device, and in your account's
encrypted vault when cloud sync is on.

## What it is used for

A saved Higgsfield credential is verified and kept ready for features that
generate images or video; nothing is sent to Higgsfield until one does, so no
credits are spent by connecting. Widget code cannot read it — it is never
exposed to `ctx.data`.
