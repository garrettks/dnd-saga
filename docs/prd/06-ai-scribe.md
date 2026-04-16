# AI Campaign Scribe

Requirements covering the scribe interface, AI parsing and routing, ambiguity resolution, campaign data stores, session management, and context awareness (FR-06 through FR-11).

---

## FR-06 — Scribe Interface

- Any campaign player has access to the Scribe panel during an active session
- Freeform text input; submitted via button or Enter key
- Multiple entries can be submitted throughout a session

## FR-07 — AI Parsing & Routing

AI extracts and routes: inventory changes, currency changes, NPC introductions/updates, location updates, quest updates, faction standing changes, story events

## FR-08 — Ambiguity Resolution

- AI asks a single targeted follow-up question for ambiguous entries
- Skipped clarifications stored in Pending Review bucket
- AI never silently drops ambiguous information

**Submitter flow (real-time):** When an ambiguous entry is detected, `scribe.ambiguity_question` fires to the submitter with `{ entryId, question }`. A non-blocking banner appears: "The scribe needs clarification on your last entry." Tapping it opens a clarification drawer showing the original text and the question. The player types a response and submits, or taps "Skip" — both call `POST /scribe/:entryId/resolve`.

**Submitter flow (missed prompt):** If the player was offline or backgrounded and missed the AppSync event, they can open the Scribe panel and tap "My Entries." This calls `GET /scribe/mine` and shows all the player's submissions with status badges (Processing, Resolved, Needs Clarification). Entries with `status: "ambiguous"` show a "Respond" button that opens the same clarification drawer.

## FR-09 — Campaign Data Stores

Session Timeline, NPC Roster, Locations, Quest Log, Faction Standings, Party Inventory & Currency

## FR-10 — Session Management

- Sessions started and ended explicitly by any campaign member
- On session end, AI generates a Session Summary paragraph

**Session Summary Display:** The session history list shows each session with its date, name, and a status badge. While the summary is generating after session end, the badge reads "Summarizing…". When `session.summary_ready` fires via AppSync, the badge updates to "View Summary" without requiring a page reload. Tapping the badge expands an inline summary panel beneath the session row — there is no separate detail page. If a member loads the session list after the summary is already available, `GET /sessions/:sessionId/summary` is called for any session with `summaryAvailable: true` on initial render.

## FR-11 — Campaign Context Awareness

- AI has access to full campaign history and current state
- Does not invent details — flags unresolvable references
