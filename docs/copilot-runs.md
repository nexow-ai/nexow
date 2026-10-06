# Copilot runs — durable, cross-device turns

A Copilot turn in **platform mode** (signed in, Nexow credits) is a **run the server
owns**. The browser that sent it streams the steps while it stays connected, but the
turn does not depend on that browser: close the tab, sleep the phone, switch devices,
and the answer still lands in the conversation. Every signed-in device paints the run
live and receives the finished chat through the normal document replication.

Private/BYOK mode is unchanged: the loop runs in the browser with the user's own key
(the key never leaves the device, so the server cannot continue it).

## Moving parts

| Piece | Where |
|---|---|
| Contract (payload, checkpoint, frames, validators) | `app/copilot/copilotRun.ts` |
| Shared LoopEvent → timeline recorder | `app/copilot/copilotEvents.ts` |
| Table + RLS + realtime | `supabase/migrations/0150_copilot_runs.sql` |
| Run engine (lease, gate, loop, checkpoint, persist) | `server/utils/copilotRunner.ts` |
| Server tool executor | `server/utils/copilotServerTools.ts` |
| Account state adapter (screens, widgets, connections, vault) | `server/utils/copilotUserData.ts` |
| Server-side widget builds | `server/utils/copilotWidgetBuild.ts` |
| Attached route | `server/api/copilot/run.post.ts` |
| Stop / trade confirmation | `server/api/copilot/runs/[id]/{cancel,confirm}.post.ts` |
| Sweep (every minute) | `server/tasks/copilot/run.ts` (`copilot:run` in `nuxt.config.ts`) |
| Browser transport | `app/copilot/copilotRunClient.ts` |
| Cross-device mirror | `app/composables/copilot/useCopilotRuns.ts` + `plugins/copilot-runs.client.ts` |
| Panel integration | `useCopilot.ts` (`runSend` platform branch, `applyMirroredRuns`, `reconcileTail`) |

## Lifecycle of a turn

1. **Send.** The browser appends the user turn and a `running` assistant stub, persists
   the conversation (as before), and POSTs `/api/copilot/run` with everything the turn
   needs: the Anthropic-shaped history, the user message as stored, model, reasoning
   dial, tool scope, and the screen the user is looking at.
2. **Row first.** The route inserts a `copilot_runs` row (`running`, route-held lease)
   before the model is called. `(user_id, turn_id)` is unique, so a retried POST gets
   the existing row instead of forking the turn.
3. **Execute.** `executeCopilotRun` opens the credit gate (kind `copilot`), builds the
   system prompt with a *background run* addendum, and runs the same
   `runCopilotAgentLoop` the browser used, with `makeCopilotServerExecutor` for tools.
   Every loop event is streamed to the attached browser as a `CopilotRunFrame` and
   folded into the row's **checkpoint** (`progress`): the timeline so far, usage, and
   the loop transcript at each round boundary (`onRound`).
4. **Settle.** On completion the assistant message is written **into the conversation
   doc** (`copilot` collection, origin `server:copilot-run`): the stub with the same id
   is replaced, the user turn is ensured, the doc's usage advances once, a `usage` event
   is written. Then the row flips to `done` and the attached browser gets `__done`.
   Failures settle the same way with an `error` event carrying a machine `code`.
5. **Detach.** If the browser disconnects, the route keeps the attempt alive for a
   short grace inside `waitUntil` (a nearly finished turn lands now), then aborts it
   with reason `detach`: the runner writes a final checkpoint and requeues the row.
   The `copilot:run` sweep claims it within a minute and **resumes** from the
   transcript — completed rounds (tool calls included) are not re-run; only the
   round that was cut off is regenerated. A `create_widget` that was mid-flight is
   adopted by widget id rather than built twice.
6. **Stop.** Any device POSTs `/runs/:id/cancel`. A live attempt sees `cancelled_at` at
   its next round boundary (or immediately, when the attached tab also aborts its
   fetch); a queued run is settled from its checkpoint right there.

## What other devices see

`useCopilotRuns` mirrors the account's active runs over realtime (owner-scoped RLS on
`copilot_runs`). `useCopilot.applyMirroredRuns` then:

- paints a run's checkpoint into an open conversation that this tab is not itself
  attached to (`session.remoteRunId`, composer locked, header pulse on);
- adopts the finished doc when the row reports `done`/`error` — and, if a stale client
  write beat the server's doc write, repairs the doc from the row's final checkpoint;
- shows a **trade confirmation** parked on the row (`pending_confirm`) through the
  normal order-confirm dialog and answers via `/runs/:id/confirm`; first answer wins.

A conversation loaded from storage whose last turn is still `running` is **not**
declared interrupted until the mirror has answered once (`reconcileTail`). That was
the old bug: a reload marked a live turn interrupted and overwrote the row with it.

## Tools in a background run

| Works server-side | Not available (honest tool error) |
|---|---|
| `web_search`, `list_connections`, `market_history` (keyless venues), `query_database` (postgres/clickhouse via the vault), `account_snapshot` / `place_order` / `close_position` (OANDA, confirmation required) | `read_sheet`, `social_feed`, `vector_search`, `link_widgets` |
| `list_widgets`, `read_widget`, `list_screens`, `create_screen`, `switch_screen`, `arrange_widgets`, `list_links` | |
| `create_widget`, `refine_widget` — through a real `widget_build_jobs` row executed by `executeBuildJob`, so the version, thread, spend and cross-device "building…" state match a browser build | |

Screens and widget boxes are read from, and edited in, the account's
`workspace_layouts` row — the layout's only home since that cutover; the legacy
`user_docs` `workspaces`/`screen` collections are never read. Each edit replaces one
screen inside the blob under compare-and-set on `rev`, stamped with the run origin so
every open tab adopts it live. Live-collaboration screens are refused (their geometry
lives in `screen_collab_layout`). Edits target a nominal 1440×860 canvas; every device
re-tiles for its own viewport. `switch_screen` updates the account's last-active
pointer (not live-applied, by design).

## Limits and knobs

- `COPILOT_RUN_TIMEOUT_MS` (12 min) bounds one **attempt**, not the turn: an attempt
  that ran out of clock after completing rounds is requeued and resumed.
- `COPILOT_RUN_LEASE_MS` (3 min) with a heartbeat; the sweep re-claims expired leases,
  `MAX_ATTEMPTS` 4 (attempts resume, they do not restart).
- Checkpoints are throttled to 1.5 s for text deltas and immediate for structural
  events; the progress JSON is capped (~400 KB) by trimming reasoning, then tool
  payloads.
- Crons run in production only (`wrangler.jsonc` clears them for dev/stg), so a
  detached run on a preview deployment waits for the next attached client.
