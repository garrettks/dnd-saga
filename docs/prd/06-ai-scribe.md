# AI Campaign Scribe

Requirements covering the two scribe systems (Campaign Scribe and DM Scribe), the Scribe Keeper role, AI parsing and routing, ambiguity resolution, campaign data stores, session management, and context awareness (FR-06 through FR-11, FR-74 through FR-75).

---

## FR-06 — Scribe Overview & Scribe Keeper

There are two distinct scribes:

- **Campaign Scribe** — the party's shared narrative record. Used to log story events, NPC introductions, inventory changes, quest updates, and other events visible to all campaign members. Operated by one designated **Scribe Keeper** per campaign.
- **DM Scribe** — the DM's private scribe. Used to log DM-only notes, secrets, and planning. Visible to the DM only. Specified in FR-74.

**Scribe Keeper designation:**

- The DM designates one campaign member as Scribe Keeper at the start of each session (see FR-10 session start flow) or at any time from Campaign Settings → Members
- Only the Scribe Keeper (and the DM) may submit entries to the Campaign Scribe
- The DM may change the Scribe Keeper at any time; the previous Scribe Keeper loses submit access immediately
- If no Scribe Keeper has been designated, only the DM may submit to the Campaign Scribe
- All campaign members (including non-Scribe Keepers) can read the Campaign Scribe history

**Scribe Keeper disconnect and auto-reassignment:**

- If the Scribe Keeper's WebSocket connection drops and is not restored within 5 minutes, the system automatically promotes the connected campaign member with the earliest join date as the new Scribe Keeper
- If no other players are connected, the DM becomes Scribe Keeper
- A `scribe.keeper_changed` AppSync event fires to all members with `{ newKeeperId, reason: "disconnect_timeout" }` — a non-blocking banner informs everyone of the change
- When the original Scribe Keeper reconnects after being replaced, they receive a notification: "The Scribe Keeper role was transferred to [member] while you were offline." They do not automatically reclaim the role — the DM must reassign it explicitly

**Scribe Keeper UI:**

- The Scribe Keeper sees the Campaign Scribe panel as a persistent chat-style input in their main campaign view
- Non-Scribe Keeper players see the Campaign Scribe history (read-only) but no input field
- The DM sees both the Campaign Scribe panel and the DM Scribe panel (FR-74)

## FR-07 — AI Parsing & Routing

When a Campaign Scribe entry is submitted, the AI extracts and routes to the following data stores:

Inventory changes, currency changes, NPC introductions/updates, location updates, quest updates, faction standing changes, story events (session timeline)

## FR-08 — Ambiguity Resolution

- AI asks a single targeted follow-up question for ambiguous entries
- Skipped clarifications stored in Pending Review bucket
- AI never silently drops ambiguous information

**Submitter flow (real-time):** When an ambiguous entry is detected, `scribe.ambiguity_question` fires to the submitter with `{ entryId, question }`. A non-blocking banner appears: "The Scribe needs clarification on your last entry." Tapping it opens a clarification drawer showing the original text and the question. The player types a response and submits, or taps "Skip" — both call `POST /scribe/:entryId/resolve`.

**Submitter flow (missed prompt):** If the submitter was offline or backgrounded, they can open the Scribe panel and tap "My Entries." This calls `GET /scribe/mine` and shows all their submissions with status badges (Processing, Resolved, Needs Clarification). Entries with `status: "ambiguous"` show a "Respond" button that opens the same clarification drawer.

## FR-09 — Campaign Data Stores

Session Timeline, NPC Roster, Locations, Quest Log, Faction Standings, Party Inventory & Currency

## FR-10 — Session Management

- Sessions started and ended explicitly by the DM only
- On session end, AI generates a Session Summary paragraph from the session timeline events and raw scribe entry text (both sources used for richer context)
- The Session Summary is visible to all campaign members

**Session Start Flow:**
1. DM taps "Start Session" from the campaign home screen
2. A "New Session" dialog opens with two fields: **Session Name** (required, pre-filled with "Session N" where N is the next number) and **Scribe Keeper** (a member picker defaulting to whoever held the role last session)
3. DM confirms or changes the Scribe Keeper selection, then taps "Start Session"
4. App calls `POST /sessions` with `{ name, scribeKeeperId }` — the server creates the session, sets the Scribe Keeper, and fires `session.started` and `scribe.keeper_changed` to all members
5. All connected members receive a `session.started` alert and the campaign home screen transitions to the active session view
6. The selected Scribe Keeper sees their Scribe input panel activate; other players see the read-only Campaign Scribe history panel

**Session End Flow:**

1. If the campaign is currently in Combat mode, ending the session first forces the active encounter to close: server runs the encounter-end sequence (encounter summary computed, `encounter.ended` fires, mode returns to Exploration), then proceeds
2. DM taps "End Session" from the campaign header
3. A confirmation dialog appears: "End [Session Name]? This will generate a session summary and close the session for all players."
4. DM confirms → app calls `POST /sessions/:id/end`
5. Server:
   - Marks the session as ended with an `endedAt` timestamp
   - Clears the active Scribe Keeper (no keeper until the next session starts)
   - Resets Character Advisor conversation history for all characters in the campaign (FR-79)
   - Triggers async AI session summary generation
6. `session.ended` fires to all members; all players receive a "Session ended" banner and the campaign home returns to its inactive state (no active session, Start Session CTA visible to DM)
7. The session appears in the session history list with a "Summarizing…" badge until `session.summary_ready` fires

**Session Summary Display:** The session history list shows each session with its date, name, and a status badge. While the summary is generating after session end, the badge reads "Summarizing…". When `session.summary_ready` fires via AppSync, the badge updates to "View Summary" without requiring a page reload. Tapping the badge expands an inline summary panel beneath the session row — there is no separate detail page. If a member loads the session list after the summary is already available, `GET /sessions/:sessionId/summary` is called for any session with `summaryAvailable: true` on initial render.

## FR-11 — Campaign Context Awareness

- The Campaign Scribe AI has access to campaign history and current party state — it does not see DM Scribe entries
- The DM Scribe AI has access to all campaign history, campaign scribe history, and DM scribe history
- Neither AI invents details — both flag unresolvable references

---

## FR-74 — DM Scribe

- The DM Scribe is a private scribe panel accessible only in the DM View
- The DM submits freeform entries the same way as the Campaign Scribe (chat-style input)
- The AI routes DM Scribe entries to DM-only data stores: `dm_notes` on NPCs and locations, and a private DM timeline not visible to players
- DM Scribe history is never broadcast to campaign members via AppSync
- The DM can search and browse their own DM Scribe history independently of the Campaign Scribe history

**DM Scribe routing targets:**

| Entry type | Routes to |
| --- | --- |
| NPC secret / motive | `dm_notes` on the matching NPC |
| Location secret / trap | `dm_notes` on the matching location |
| Planning note / future event | `dm_timeline_events` (private table) |
| General observation | `dm_timeline_events` |

## FR-78 — DM Campaign History Query

The DM Scribe panel operates in two modes toggled by a tab at the top of the panel: **Record** (default, existing FR-74 behavior) and **Query**.

In Query Mode, the DM can ask natural language questions about the full campaign record — both the player-visible campaign history and their private DM notes — and receive a conversational answer without writing anything to any data store.

**Example queries:**
- "What do we know about the Iron Circle so far?"
- "List all NPCs we've met in Undermountain."
- "What was the party's standing with the Harpers after last session?"
- "Have I noted anything about the mayor's true motives?"

**Query Mode behavior:**
- The input field and Send button behave identically to Record Mode, but the AI is invoked with read-only tools only (see FR-78 engine spec)
- Responses appear in the chat panel inline with prior queries, styled differently from recorded entries (gray background vs. white) so the DM can visually distinguish Q&A from the record log
- Query responses are never stored as DM Scribe entries — they do not appear in the DM Scribe history and are not retrievable after the session
- Query Mode is session-scoped: the in-panel conversation resets when a new session starts
- Rate limit: 20 queries per session (separate counter from the DM's Record Mode submissions)

**Scope restriction:** Query Mode has access to all campaign data the DM can see — campaign timeline, NPC roster, locations, quests, faction standings, party inventory, and DM notes. It does not have access to individual players' personal notes (FR-82). If a question has no answer in the campaign record, the AI says so explicitly rather than speculating.

## FR-75 — Combat Stats Entry on Turn Screen

- During an active encounter, any player can log their own combat stats directly from their turn screen — no scribe entry required
- The turn screen shows a quick-entry form: damage dealt (value + damage type + target combatant), healing done (value + target), kill/KO toggle
- Submitted stats go directly to encounter events (`POST /encounters/:id/events`) — they bypass narrative AI processing entirely
- Stats are tagged `source: "player_self_report"` to distinguish from DM-entered and scribe-parsed entries
- The DM sees all player-submitted stats in real time in the Combat Stats panel
