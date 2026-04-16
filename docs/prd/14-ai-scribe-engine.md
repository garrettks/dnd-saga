# AI Scribe Engine

Requirements covering how the AI Scribe processes freeform entries: orchestration architecture, campaign memory retrieval, tool use, processing state, destructive operation safeguards, system prompt constraints, and the DM Scribe engine (FR-57 through FR-68, FR-76 through FR-77).

---

## FR-57 — Orchestration Architecture

- The Scribe runs as a backend Lambda function invoked by `POST /scribe`
- On receiving an entry, the Lambda: assembles context → calls Claude API with tools enabled → executes returned tool calls against internal APIs → publishes results via AppSync
- The submitting client receives an immediate `202 Accepted` response; all further updates arrive via AppSync events
- The Lambda is the only caller of the Claude API for Scribe operations — no AI calls originate from the client

## FR-58 — Campaign Memory Store

All campaign entities are indexed in the central `campaign_embeddings` table (see ARCHITECTURE.md): NPCs, locations, quests, factions, timeline events, session summaries, and party inventory snapshots. Entity tables do not have individual embedding columns — all embeddings are centralized there.

**Embedding provider:** Amazon Titan Embed Text v2 via Amazon Bedrock. Output dimension: 1024. No additional vendor dependency beyond the existing AWS stack.

**Chunking strategy:** Each entity is embedded as a single chunk where possible. If the combined text (name + description + notes) exceeds 512 tokens, split on sentence boundaries with a 50-token overlap window. Minimum chunk size: 20 tokens.

**Chunk text format:** Every chunk is prefixed with a structured metadata header so entity IDs are always present in retrieved context — the AI requires these IDs to call update tools correctly:

```text
[type:{entity_type} id:{entity_id}] {Name} ({key attribute}) — {text content}
```

Example:

```text
[type:npc id:abc-123] Lord Harwick (Alive, Location: Thornwall) — A scheming noble who secretly serves the Iron Circle. Betrayed the party in Session 3 by selling their route to the bandits.
```

**Party inventory snapshot text:** Generated as `"Party inventory: {name} ×{qty}, ..."` with currency appended: `"Party funds: {gp}gp {sp}sp {cp}cp"`. Re-embedded whenever an item is added, removed, or its quantity changes.

**DM content isolation:** DM-only content (`dm_notes` fields on NPCs and locations, all `dm_timeline_events` rows) is stored with `is_dm_only = TRUE`. Campaign Scribe semantic searches always filter `WHERE is_dm_only = FALSE`. DM Scribe and DM Query Mode searches omit this filter and see all rows for the campaign.

**Semantic search query:**

```sql
SELECT entity_type, entity_id, chunk_text
FROM campaign_embeddings
WHERE campaign_id = $campaign_id
  AND is_dm_only = FALSE        -- omit for DM Scribe / DM Query Mode
ORDER BY embedding <=> $query_embedding
LIMIT 10;
```

`$query_embedding` is generated from the submitted entry text using Titan Embed immediately before the AI call.

**Fallback:** If semantic search returns no results with cosine similarity above 0.7, inject the most recent 5 timeline events as context instead.

**Relationship data:** Entities carry structured relationship fields (e.g., `npc.factionIds`, `npc.locationId`, `quest.npcIds`, `quest.factionIds`). When an entity is retrieved, the Lambda fetches its related entities by ID and injects brief summaries. Cap: maximum 3 related entity summaries per retrieved entity, each truncated to 200 characters. Total retrieved context (chunks + related summaries) is capped at 6,000 tokens.

## FR-59 — Context Assembly

Each AI call is assembled from three layers, in order:

1. **Fixed context (cached):** System prompt, campaign name and description, party roster (character names, classes, levels, current HP), current party currency and inventory item list, current app mode, current session name. When `currentMode` is `"combat"`, the fixed context also includes the active encounter name, encounter ID, and the full combatant roster (each combatant's ID, name, and type) — required for the `log_combat_stat` and `apply_condition` tools to function.
2. **Retrieved context (per-entry):** Top-K chunks from vector store semantic search, plus related entity summaries resolved from relationship fields
3. **Current entry:** Submitted text, plus any clarification response if this is a re-submission after FR-08 ambiguity resolution

Fixed context is submitted with prompt caching enabled. Retrieved and entry context are not cached.

## FR-60 — Processing State

- On entry submission, `scribe.processing` fires to the submitter and the DM with `{ entryId, status: "processing" }`
- The submitter's Scribe panel displays a "Scribe is thinking…" indicator while processing is active
- The DM's Scribe panel shows a subtle "Processing entry…" status for the same duration
- On completion, `scribe.entry_processed` fires to all campaign members with `{ entryId, status: "resolved", summary: string }` — the summary is a one-sentence description of what was recorded (e.g., "Added NPC 'Lord Harwick' and updated the Thornwall location.")
- On failure, `scribe.entry_processed` fires with `{ entryId, status: "failed" }`; the entry moves to the Pending Review bucket

## FR-61 — Tool Use

- The AI is given a defined set of tools (see FR-62); it may call multiple tools per entry
- All tool calls are executed server-side by the orchestration Lambda — never client-side
- Tool results are returned to the AI in a follow-up message before the final response is generated
- If a tool call fails (e.g., entity not found), the Lambda returns the error to the AI; the AI may retry with corrected parameters or call `flag_for_review` instead

## FR-62 — Tool Definitions

| Tool | Purpose | Maps to |
| --- | --- | --- |
| `add_npc` | Add a new NPC to the campaign roster | `POST /campaigns/:id/npcs` |
| `update_npc` | Update an existing NPC's details or status | `PATCH /campaigns/:id/npcs/:npcId` |
| `add_location` | Add a new location | `POST /campaigns/:id/locations` |
| `update_location` | Update an existing location | `PATCH /campaigns/:id/locations/:locationId` |
| `add_quest` | Add a new quest | `POST /campaigns/:id/quests` |
| `update_quest` | Update quest status or details | `PATCH /campaigns/:id/quests/:questId` |
| `update_faction_standing` | Update party standing with a faction | `PATCH /campaigns/:id/factions/:factionId` |
| `update_party_inventory` | Add or update items in party inventory | `PATCH /campaigns/:id/inventory` |
| `update_currency` | Adjust party currency | `PATCH /campaigns/:id/currency` |
| `add_timeline_event` | Record a story event in the session timeline | `POST /campaigns/:id/timeline` |
| `log_combat_stat` | Record a combat stat during an active encounter | `POST /encounters/:encounterId/stats` |
| `apply_condition` | Apply a condition to a combatant | `POST /encounters/:encounterId/combatants/:id/conditions` |
| `find_entity` | Look up an entity by name when it was not returned by semantic search | Internal — queries `npcs`, `locations`, `quests`, `factions` by name |
| `ask_clarification` | Trigger the ambiguity resolution flow (FR-08) | Internal — fires `scribe.ambiguity_question` |
| `flag_for_review` | Move entry to Pending Review without changes | Internal — fires `scribe.flagged` |
| `request_destructive_confirmation` | Request user confirmation before a destructive operation | Internal — fires `scribe.confirmation_required` |

The AI may not call any endpoint not represented in this tool list.

**Tool parameter schemas** (fields marked `*` are required):

| Tool | Parameters |
| --- | --- |
| `add_npc` | `name*: string`, `description?: string`, `status?: "alive"\|"unknown"\|"deceased"`, `factionId?: string`, `locationId?: string`, `notes?: string` |
| `update_npc` | `npcId*: string`, `name?: string`, `description?: string`, `status?: "alive"\|"unknown"\|"deceased"`, `factionId?: string`, `locationId?: string`, `notes?: string` |
| `add_location` | `name*: string`, `description?: string`, `parentLocationId?: string`, `notes?: string`, `isCurrentPartyLocation?: boolean` |
| `update_location` | `locationId*: string`, `name?: string`, `description?: string`, `parentLocationId?: string`, `notes?: string`, `isCurrentPartyLocation?: boolean` |
| `add_quest` | `title*: string`, `description?: string`, `giverNpcId?: string` |
| `update_quest` | `questId*: string`, `title?: string`, `description?: string`, `status?: "active"\|"completed"\|"failed"\|"abandoned"` |
| `update_faction_standing` | `factionId*: string`, `standingDelta*: number` (−100 to +100, applied as delta to current value), `note?: string` |
| `update_party_inventory` | `action*: "add"\|"update"\|"remove"`, `itemName*: string` (matched case-insensitively), `quantityDelta?: number` (positive = add, negative = remove), `description?: string` |
| `update_currency` | `gp?: number`, `sp?: number`, `cp?: number`, `ep?: number`, `pp?: number` — all values are **deltas** (positive = gain, negative = spend) |
| `add_timeline_event` | `description*: string`, `eventType?: "story_event"\|"npc_introduced"\|"npc_updated"\|"location_updated"\|"quest_updated"\|"faction_standing_changed"\|"inventory_change"\|"currency_change"` |
| `log_combat_stat` | `encounterId*: string`, `combatantId*: string`, `type*: "damage_dealt"\|"damage_taken"\|"healing"\|"kill"`, `value*: number`, `damageType?: string` |
| `apply_condition` | `encounterId*: string`, `combatantId*: string`, `condition*: string`, `durationRounds?: number` |
| `find_entity` | `entityType*: "npc"\|"location"\|"quest"\|"faction"`, `name*: string` — returns `{ found: boolean, id?: string, name?: string, summary?: string }` |
| `ask_clarification` | `entryId*: string`, `question*: string` |
| `flag_for_review` | `entryId*: string`, `reason?: string` |
| `request_destructive_confirmation` | `entryId*: string`, `action*: string`, `targetDescription*: string`, `targetId*: string` |

**`update_currency` delta semantics:** The underlying REST endpoint takes absolute values, but this tool takes deltas so the AI does not need to know current balances. The Lambda reads current balances, applies the delta, and rejects any delta that would produce a negative balance (returns an error to the AI).

**`update_party_inventory` by name:** Items are matched case-insensitively by name. If multiple items share the same name, the Lambda returns an error and the AI should call `ask_clarification` to resolve the ambiguity. The Lambda handles the item ID lookup internally.

**`find_entity` usage:** The AI should call `find_entity` when it needs to update an entity that was not returned in the semantic search results. For example, if a scribe entry references "Blackthorn" but no NPC named Blackthorn appeared in the top-10 retrieved chunks, the AI calls `find_entity` before attempting `update_npc`.

## FR-63 — Destructive Operations

- The AI cannot execute delete or destructive operations directly
- To perform a destructive operation (e.g., remove an NPC, delete a quest, clear an inventory item), the AI calls `request_destructive_confirmation` with `{ entryId, action: string, targetDescription: string, targetId: string }`
- `scribe.confirmation_required` fires to the submitter with the action description
- The submitter sees a non-blocking confirmation dialog: *"The Scribe wants to: [action description]. Confirm?"* with Confirm and Deny buttons
- On **Confirm**: app calls `POST /scribe/:entryId/confirm-destructive`; the Lambda executes the operation
- On **Deny**: the operation is skipped; the entry is marked resolved with an annotation that the destructive action was declined
- If the submitter does not respond within 60 seconds, the confirmation expires and the entry moves to Pending Review

## FR-64 — Prompt Caching

- Fixed context (system prompt + campaign config + party roster) is submitted with prompt caching enabled on every Scribe call
- Cached blocks must be structured as a leading prefix so Claude's cache can be reused across entries within the same session
- Retrieved context and the current entry are appended after the cached prefix and are not cached
- The implementation must follow Anthropic's prompt caching API requirements (minimum cacheable token length, cache\_control placement)

## FR-65 — System Prompt Constraints

The AI operates under the following constraints, encoded in the system prompt:

- **Identity:** The AI presents as "the Scribe" — a neutral, efficient record-keeper. It does not identify itself as Claude or reference being an AI model
- **No invention:** The AI does not create NPCs, locations, factions, or facts not grounded in the submitted entry or retrieved campaign context
- **No rules adjudication:** The AI does not rule on mechanical interactions — it routes rules questions to the Rules Assistant (FR-30) and flags them
- **Tone:** Responses are brief and functional. Confirmations are one sentence. The AI does not narrate, editorialize, or add flavor beyond what was submitted
- **Ambiguity threshold:** If the entry is ambiguous about *what changed* (not just details), the AI calls `ask_clarification` before writing any data. It never silently interprets ambiguous intent

## FR-66 — Embedding Updates

- Embeddings are generated or updated whenever a campaign entity is created or modified via any Scribe tool call or direct API write
- **Embedding model:** Amazon Titan Embed Text v2 via Amazon Bedrock (1024-dimensional output)
- **Async mechanism:** The Scribe Lambda invokes a dedicated Embedding Lambda asynchronously (`InvocationType: Event`) immediately after each successful tool call write. The Embedding Lambda generates the chunk text, calls Bedrock Titan, and upserts the row in `campaign_embeddings`. Embedding updates do not block the tool call response or the final AI reply.
- **Session summary embeddings:** The session-end Lambda writes the AI-generated summary to `sessions.summary`, then invokes the Embedding Lambda with `entityType: "session_summary"` before publishing the `session.summary_ready` AppSync event.
- **Failure handling:** The Embedding Lambda retries once with exponential backoff on Bedrock failure. On second failure, the stale embedding row is left in place; the next write to that entity triggers a fresh upsert. Failures are logged to CloudWatch.
- Stale embeddings (entity updated but embedding not yet regenerated) are acceptable for up to 30 seconds

## FR-67 — Observability

- Every Scribe invocation is logged with: entry ID, campaign ID, submitter ID, token counts (input/output/cached), tool calls made, latency, and final status
- Logs are accessible to the DM via a "Scribe Log" panel in Campaign Settings (read-only, last 50 entries)
- Raw prompts and AI responses are not exposed in the DM panel — only the structured outcome (tools called + results)

## FR-68 — Rate Limiting & Abuse Prevention

- Maximum of 1 active Scribe processing job per campaign at a time; additional submissions queue behind it
- Maximum of 10 Scribe submissions per non-Scribe-Keeper player per session; the Scribe Keeper is capped at 30 submissions per session; the DM has no cap when submitting via the Campaign Scribe
- Submissions exceeding the queue depth (more than 3 queued) are rejected with a user-facing message: "The Scribe is busy — try again in a moment"
- When the Scribe Keeper approaches their limit (25 of 30 used), a non-blocking warning banner appears: "You have 5 Scribe entries remaining this session." The DM can reset the Scribe Keeper's count via Campaign Settings if needed

---

## FR-76 — DM Scribe Engine

The DM Scribe is a private AI scribe for the DM, separate from the Campaign Scribe. It uses the same Lambda architecture but routes to DM-only data stores and has access to the full campaign context (both campaign and DM history).

**Key differences from the Campaign Scribe:**

| Aspect | Campaign Scribe | DM Scribe |
| --- | --- | --- |
| Submitter | Scribe Keeper (or DM) | DM only |
| Visibility | All campaign members | DM only |
| AppSync events | Broadcast to all members | DM-only private channel |
| Context | Party-visible campaign history | Full history including DM notes |
| Tools available | Campaign data tools (FR-62) | DM-only tools (FR-77) |

**DM Scribe context assembly:** Same three-layer structure as the Campaign Scribe (FR-59), but the fixed context includes all campaign data plus prior DM Scribe entries, and the vector search queries both campaign and DM embedding stores.

## FR-77 — DM Scribe Tool Definitions

| Tool | Purpose | Maps to |
| --- | --- | --- |
| `update_npc_dm_notes` | Update DM-only notes on an NPC | `PATCH /campaigns/:id/npcs/:npcId` (`dmNotes` field only) |
| `update_location_dm_notes` | Update DM-only notes on a location | `PATCH /campaigns/:id/locations/:locationId` (`dmNotes` field only) |
| `add_dm_timeline_event` | Record a private DM planning note or future event | `POST /campaigns/:id/dm-scribe/events` |
| `ask_clarification` | Trigger ambiguity resolution | Internal — fires `scribe.ambiguity_question` to DM |
| `flag_for_review` | Move entry to DM Pending Review | Internal |
| `request_destructive_confirmation` | Request DM confirmation for destructive ops | Internal — fires `scribe.confirmation_required` to DM |

The DM Scribe does not have access to Campaign Scribe write tools — it cannot create public NPCs, quests, or locations. Those must go through the Campaign Scribe.

**Tool parameter schemas** (fields marked `*` are required):

| Tool | Parameters |
| --- | --- |
| `update_npc_dm_notes` | `npcId*: string`, `dmNotes*: string` |
| `update_location_dm_notes` | `locationId*: string`, `dmNotes*: string` |
| `add_dm_timeline_event` | `description*: string`, `eventType?: "planning_note"\|"npc_secret"\|"location_secret"\|"general"` |
| `ask_clarification` | `entryId*: string`, `question*: string` |
| `flag_for_review` | `entryId*: string`, `reason?: string` |
| `request_destructive_confirmation` | `entryId*: string`, `action*: string`, `targetDescription*: string`, `targetId*: string` |

DM note embeddings are upserted to `campaign_embeddings` with `is_dm_only = TRUE`. `dm_timeline_events` rows are also embedded with `is_dm_only = TRUE`. Campaign Scribe searches (`WHERE is_dm_only = FALSE`) will never surface this content.

---

## FR-78 Engine — DM Campaign History Query

The DM Query Mode (FR-78) uses the same Lambda as the DM Scribe but is invoked with a `mode: "query"` flag that strips all write tools from the available tool list. The Lambda returns its answer synchronously in the HTTP response body (no AppSync events) — identical to the Rules Assistant pattern (FR-69).

**Context assembly:** Same three-layer structure as the DM Scribe (FR-76), giving the AI access to all campaign and DM history. Character personal notes (FR-82) are never included.

**Tool definitions (Query Mode only):**

| Tool | Purpose |
| --- | --- |
| `search_campaign_history` | Semantic search across all campaign entities and timeline events |
| `get_npc` | Fetch full NPC record including DM notes |
| `get_location` | Fetch full location record including DM notes |
| `get_quest` | Fetch full quest record |
| `get_faction_standings` | Fetch current faction standings |
| `get_party_inventory` | Fetch current party inventory and currency |
| `list_sessions` | List all sessions with names, dates, and summary availability — use this before `get_session_summary` when the session ID is unknown |
| `get_session_summary` | Fetch the AI-generated summary for a past session |

No write tools are available in Query Mode. The AI may not call `ask_clarification`, `flag_for_review`, or any mutation tool.

**Tool parameter schemas** (fields marked `*` are required):

| Tool | Parameters |
| --- | --- |
| `search_campaign_history` | `query*: string`, `entityType?: "npc"\|"location"\|"quest"\|"faction"\|"timeline_event"\|"session_summary"`, `sessionId?: string`, `limit?: number` (default 5, max 10) |
| `get_npc` | `npcId*: string` |
| `get_location` | `locationId*: string` |
| `get_quest` | `questId*: string` |
| `get_faction_standings` | *(no parameters)* — returns all factions with current standing values and labels |
| `get_party_inventory` | *(no parameters)* — returns current inventory items and all currency denominations |
| `list_sessions` | `limit?: number` (default 10) — returns `[{ sessionId, name, date, summaryAvailable }]` ordered by date descending |
| `get_session_summary` | `sessionId*: string` |

**System prompt constraints (Query Mode):**

- Answers must be grounded in retrieved campaign data — no invention or speculation
- If the campaign record has no answer, the AI says so: "I don't have anything recorded about that."
- Responses are conversational in tone but concise — no narrative embellishment
- Output capped at 800 tokens
