// Lightweight compaction contract shared by widget and link transports.
// Keep these bytes independent of the full widget generation prompt.

// ───────────────────────────── chat compaction ────────────────────────────

/** Output cap for the summariser turn. It writes prose, builds nothing, and its result
 *  is re-sent on every later turn — so a short ceiling is the point. */
export const WIDGET_SUMMARY_MAX_TOKENS = 1500

/**
 * System prompt for folding a builder conversation's older turns into one summary.
 *
 * Deliberately NOT WIDGET_CHAT_SYSTEM: that prompt's whole job is to make the model
 * write a widget, and pointing it at a transcript would produce another build. This one
 * never sees the tool surface.
 *
 * What it keeps is chosen for what a BUILDER conversation needs afterwards. The current
 * module is always re-sent in full, so the code itself never needs preserving — what
 * cannot be recovered from the code is everything the user asked for and the model
 * agreed to along the way: the rejected approaches, the stated preferences, the venue
 * decisions, the bugs already fixed once.
 */
export const WIDGET_SUMMARY_SYSTEM = `You compress the earlier part of a conversation between a user and an AI that builds a dashboard widget for them. Your summary REPLACES those turns: from then on it is the only record of them the builder has, so anything you leave out is gone.

The widget's current source code is always supplied separately and in full, so never restate or quote the code. Summarize the CONVERSATION around it.

Write a compact briefing in plain prose with short headed sections. Preserve, in this order of priority:
1. What the widget is for, and every preference or constraint the user stated — data sources and symbols, timeframes, styling, layout, wording, units, "always/never do X".
2. Decisions and their reasons: approaches tried and rejected, why the current shape was chosen, anything the user corrected the builder on.
3. Bugs already diagnosed and fixed, so the same mistake is not reintroduced.
4. Anything explicitly deferred, unfinished, or asked for but not yet done.
5. What tools and agents established — endpoints verified or found dead, response shapes, review findings not yet fixed — stated as facts, without the step-by-step activity.

Drop entirely: pleasantries, restated requests, narration of what the builder was about to do, the tool and agent activity itself (keep only what it established), and code.

Write only the summary. No preamble, no sign-off, no offer to continue.`

/** The turn that asks for the summary, appended after the transcript being folded. */
export const WIDGET_SUMMARY_REQUEST =
  'Summarize the conversation above, following your instructions. This summary replaces those turns.'
