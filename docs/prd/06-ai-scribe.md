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

## FR-09 — Campaign Data Stores

Session Timeline, NPC Roster, Locations, Quest Log, Faction Standings, Party Inventory & Currency

## FR-10 — Session Management

- Sessions started and ended explicitly by any campaign member
- On session end, AI generates a Session Summary paragraph

## FR-11 — Campaign Context Awareness

- AI has access to full campaign history and current state
- Does not invent details — flags unresolvable references
