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

**Generate with Higgsfield…** — right-click the canvas → *Insert element*, or
the **Generate** chip on an empty screen. Describe an image or a short video:

- **Images** use Higgsfield **Soul** (2K, aspect ratio of your choice).
- **Videos** use **Kling 2.5 Turbo Pro** text-to-video (5 or 10 seconds).

Nexow submits the request, waits for it (videos can take a few minutes), then
copies the finished file into your own Nexow storage and places it on the screen
as an image or video element — Higgsfield deletes outputs seven days after a
request finishes, so the canvas keeps its own copy.

Each generation is billed to your Higgsfield account. Closing the dialog only
stops Nexow waiting; Higgsfield keeps generating (and charging) the request.
Connecting costs nothing, and widget code never sees the credential.
