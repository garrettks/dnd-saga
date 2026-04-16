# Data Model Gap Analysis

An honest assessment of what's missing, underspecified, or unclear in the current data model (from `docs/ARCHITECTURE.md`) relative to the PRD requirements. Every gap here represents something that would either break a feature or leave implementation teams guessing.

The architecture doc lists table names but specifies no columns, no foreign keys, no constraints, and no enums. The gaps below call out specific missing concepts rather than simply noting "this table needs columns" — though the column gap is pervasive and noted in the first item.

---

## 1. No Column-Level Schema for Any Table

**What's missing:** Every table in the data model is listed by name and one-line description only. No primary keys, foreign keys, nullable constraints, data types, indices, or unique constraints are specified.

**Why it matters:** Every downstream decision — API contract, Lambda query logic, Aurora migrations, CDK schema scripts — must invent schema independently. Teams will produce incompatible schemas unless this is resolved before implementation begins.

**Proposed solution:** Define the full column set for each table in the architecture doc (or a separate `docs/SCHEMA.md`). Use PostgreSQL DDL syntax or a structured table format. The gaps below identify specific columns/relationships that are missing even conceptually.

---

## 2. `users` — No Cognito Linkage

**What's missing:** No `cognito_user_id` (the Cognito `sub` claim) column is documented. Without it there's no way to resolve an incoming JWT to a local `users` row — every Lambda handler would need to do a full-table scan on email, or this mapping is implicit and undocumented.

**Why it matters:** Every authenticated API call starts with "who is this user?" If the mapping to a local row isn't explicit and indexed, this is a performance and correctness problem from day one.

**Proposed solution:** Add `cognito_user_id VARCHAR UNIQUE NOT NULL` as the indexed lookup key. Also needs: `email`, `display_name`, `avatar_url`, `created_at`, `updated_at`.

---

## 3. `campaigns` — No Mode State or Active Encounter Pointer

**What's missing:** The current mode (`exploration` / `combat` / `rest`) and a pointer to the active encounter must be persisted somewhere. Neither is in the documented schema. Also missing: `rest_type` (short vs. long) when in rest mode.

**Why it matters:** On reconnect or page reload, the client must restore the current campaign state. If mode is not persisted, a reconnecting player has no way to know whether combat is active. Mode transitions are DM-only (FR-36) — the server must enforce this, which requires reading the stored mode.

**Proposed solution:** Add to `campaigns`: `current_mode ENUM('exploration','combat','rest') NOT NULL DEFAULT 'exploration'`, `active_encounter_id UUID REFERENCES encounters(id) NULLABLE`, `active_session_id UUID REFERENCES sessions(id) NULLABLE`, `rest_type ENUM('short','long') NULLABLE`.

---

## 4. `campaigns` — Invite Code State Machine Undefined

**What's missing:** FR-32 requires a unique shareable invite code that the DM can revoke and regenerate. No columns for `invite_code`, `invite_code_active`, or revocation state appear in the schema.

**Why it matters:** Revoke + regenerate is not just a value swap — it must invalidate any in-flight join attempts using the old code. The state machine (active / revoked) needs to be explicit to enforce this on the server.

**Proposed solution:** Add to `campaigns`: `invite_code VARCHAR(16) UNIQUE`, `invite_code_active BOOLEAN NOT NULL DEFAULT TRUE`, `invite_code_updated_at TIMESTAMP`. A separate `campaign_invites` history table is only warranted if audit history is required (not specified in PRD — single-column approach is sufficient for MVP).

---

## 5. `campaign_members` — Character Linkage Undefined

**What's missing:** FR-33 says "on joining, a player links one character to the campaign." The relationship between `campaign_members` and `characters` is not documented. It's unclear whether `character_id` is a column on `campaign_members`, whether one player can link multiple characters to a campaign, and whether characters are global to a user or per-campaign.

**Why it matters:** This is the central join that makes the app function. If a player can have only one character per campaign (which FR-33 implies), `campaign_members` needs a `character_id FK NULLABLE` column. If a player can have multiple, a junction table is needed.

**Proposed solution:** Add `character_id UUID REFERENCES characters(id) NULLABLE` to `campaign_members`. Document the constraint: one character per membership. Characters themselves should have `owner_user_id` and `campaign_id` to prevent cross-campaign character access.

---

## 6. `characters` — Core Stat Columns Not Specified

**What's missing:** FR-03 maps a large set of DDB data onto the character model: ability scores and modifiers, HP (current/max/temp), AC, speed, initiative modifier, proficiency bonus, saving throws, skill proficiencies, class, subclass, level, background, race/species, `last_synced_at`, and a raw DDB JSON blob for unmapped fields. None of these columns are in the schema.

**Why it matters:** The character sheet is the most data-rich view in the app. The API cannot be implemented without knowing where these fields live. The DDB sync Lambda (FR-02) has no defined target schema to write into.

**Proposed solution:** Define the full column set. Use `JSONB` for saving throws, skill proficiencies, and the raw DDB blob to avoid excessive column sprawl for infrequently-queried fields. Key structured columns: `hp_current`, `hp_max`, `hp_temp`, `ac`, `speed`, `initiative_modifier`, `proficiency_bonus`, `str/dex/con/int/wis/cha` (6 columns), `class`, `subclass`, `level`, `race`, `background`, `ddb_character_id`, `last_synced_at`, `raw_ddb_json JSONB`.

---

## 7. No `character_features` Table (or JSONB Column)

**What's missing:** FR-03 lists "features, traits, and feats" as synced data. FR-25 requires every feature to be tappable for a rules lookup. No table or column captures this structured data.

**Why it matters:** If features are stored as a raw text blob, tap-to-lookup (FR-25) cannot work — the app needs a named, slugged reference to look up the rule. If they're not stored at all, DDB sync silently drops them.

**Proposed solution:** Add a `character_features JSONB` column to `characters` with structure `[{ name, slug, source, description, usageLimit?, usesRemaining? }]`. Alternatively, a `character_features` table with `character_id`, `feature_name`, `feature_slug`, `feature_type` (feature/trait/feat), `usage_limit`, `uses_remaining`. A structured table is preferred if usage tracking (class feature charges) is needed — `character_resources` may serve this purpose, but the relationship to features is unspecified.

---

## 8. `sessions` — Missing Key Columns

**What's missing:** `campaign_id` FK, `started_by` (user_id), `start_time`, `end_time`, `status` (`active`/`ended`), `name`, and `summary` (AI-generated text from FR-10) are all absent.

**Why it matters:** The session summary (FR-10) has no storage target. `started_by` is required to display who started the session in history. Without `status`, the server cannot enforce "only one active session at a time."

**Proposed solution:** Add `campaign_id UUID NOT NULL`, `started_by UUID REFERENCES users(id)`, `name VARCHAR`, `status ENUM('active','ended')`, `started_at TIMESTAMP`, `ended_at TIMESTAMP NULLABLE`, `summary TEXT NULLABLE` (populated after AI generation), `summary_generated_at TIMESTAMP NULLABLE`.

---

## 9. Sessions ↔ Encounters Relationship Not Documented

**What's missing:** FR-18 says all combat stats are scoped to an active encounter, and encounters belong to sessions. No `session_id` FK on `encounters` is documented.

**Why it matters:** Session-level stat rollups (FR-23) require joining encounters to sessions. Without this FK, there's no way to answer "which encounters happened in session 3?" The relationship is implied but never made explicit.

**Proposed solution:** Add `session_id UUID REFERENCES sessions(id) NOT NULL` to `encounters`. Add `campaign_id UUID REFERENCES campaigns(id) NOT NULL` as well for direct campaign-scoped queries without joining through sessions.

---

## 10. `encounters` — Status, Round, and Turn Pointer Missing

**What's missing:** `status` (pending/active/ended), `current_round` (integer), `current_turn_combatant_id` (FK to encounter_combatants), `started_at`, `ended_at`, and `name` are all absent from the documented schema.

**Why it matters:** The turn order tracker (FR-40) requires the server to know whose turn it is authoritatively — not just clients. "End Turn" must advance the server's pointer and broadcast to all clients. Without `current_round` and `current_turn_combatant_id` as persisted state, a reconnecting client cannot reconstruct the encounter mid-combat.

**Proposed solution:** Add `name VARCHAR`, `status ENUM('active','ended')`, `current_round INT DEFAULT 1`, `current_turn_combatant_id UUID REFERENCES encounter_combatants(id) NULLABLE`, `started_at TIMESTAMP`, `ended_at TIMESTAMP NULLABLE` to `encounters`.

---

## 11. `encounter_combatants` — Critical Combat Columns Missing

**What's missing:** The combatant type (player character vs. enemy vs. NPC), initiative, turn order position, HP fields, and defeat state are all absent.

**Why it matters:** HP tracking (FR-41), death save mode (FR-42), and initiative ordering (FR-39) all depend on structured combatant state. Enemy HP must be stored on the combatant row (not the character row) because HP changes mid-combat and enemies may not have a `characters` record.

**Why it especially matters for enemies:** Enemy HP is DM-only (FR-41). The access control enforcement requires knowing which combatants are enemies — a `type` field is the only clean way to do this at the query layer.

**Proposed solution:** Add to `encounter_combatants`: `encounter_id UUID NOT NULL`, `character_id UUID REFERENCES characters(id) NULLABLE` (null for enemies), `type ENUM('player_character','enemy','npc') NOT NULL`, `name VARCHAR NOT NULL`, `hp_current INT`, `hp_max INT`, `hp_temp INT DEFAULT 0`, `initiative INT NULLABLE`, `initiative_modifier INT DEFAULT 0`, `turn_order INT NULLABLE`, `is_defeated BOOLEAN DEFAULT FALSE`, `death_save_successes SMALLINT DEFAULT 0`, `death_save_failures SMALLINT DEFAULT 0`, `is_stable BOOLEAN DEFAULT FALSE`.

---

## 12. Death Save State Lives in the Wrong Place

**What's missing:** FR-42 requires tracking death save successes, failures, stabilization, and the 2024 special rules (natural 1 = 2 failures, natural 20 = restored to 1 HP). This state is encounter-specific and per-combatant, but there's no table or column for it.

**Why it matters:** Death saves reset between encounters. Storing them on the `characters` table (persistent) would be wrong — they must be on `encounter_combatants`. If this isn't explicit, implementations will likely put them on the wrong table.

**Proposed solution:** Add `death_save_successes`, `death_save_failures`, `is_stable`, and `is_dead` columns to `encounter_combatants` (see Gap 11). The natural 20 rule (restore to 1 HP) is logic in the Lambda, not schema — but the outcome columns must be present.

---

## 13. `concentration_tracking` — Encounter Scope and Active State Unclear

**What's missing:** The relationship between `concentration_tracking` and `encounter_combatants` is not specified. It's also unclear whether a row represents a current active concentration or a historical log. Auto-drop logic (unconscious, encounter end, failed save) requires knowing which concentration spells are currently active.

**Why it matters:** The concentration check prompt (FR-43) fires when a concentrating player takes damage. If the Lambda can't efficiently query "is this combatant currently concentrating, and on what spell?", the feature breaks.

**Proposed solution:** Add to `concentration_tracking`: `combatant_id UUID REFERENCES encounter_combatants(id) NOT NULL`, `encounter_id UUID REFERENCES encounters(id) NOT NULL`, `spell_name VARCHAR NOT NULL`, `spell_slug VARCHAR`, `started_at_round INT`, `is_active BOOLEAN DEFAULT TRUE`. Add a unique constraint on `(combatant_id, encounter_id, is_active)` where `is_active = true` — a combatant can only concentrate on one spell at a time.

---

## 14. `combatant_conditions` — Duration Tracking Incomplete

**What's missing:** FR-44 requires conditions to auto-remove at expiry after a set number of rounds. The current schema doesn't document `applied_at_round` or `expires_at_round`, which are needed to calculate expiry when `turn/next` is called.

**Why it matters:** The "End Turn" handler must check for expiring conditions on each turn advance. Without `expires_at_round`, it can't do this calculation.

**Proposed solution:** Add to `combatant_conditions`: `combatant_id UUID NOT NULL`, `encounter_id UUID NOT NULL`, `condition VARCHAR NOT NULL`, `applied_at_round INT NOT NULL`, `duration_rounds INT NULLABLE` (null = indefinite), `expires_at_round INT NULLABLE` (computed: `applied_at_round + duration_rounds`), `applied_by UUID REFERENCES users(id)`.

---

## 15. No Session-Level or Campaign-Level Stats Tables

**What's missing:** FR-23 requires session-level and campaign-level cumulative combat stats with charts. Only `encounter_stats_summary` exists (per-encounter). There's no `session_stats_summary` or `campaign_stats_summary` table.

**Why it matters:** Session and campaign rollups cannot be efficiently produced by joining `combat_events` across potentially hundreds of encounters at query time — especially for charts. Without pre-rolled summary tables, every stats page load requires a full aggregation scan.

**Proposed solution:** Add two tables:
- `session_stats_summary`: `session_id PK`, `encounter_count`, `per_character_stats JSONB`, `totals JSONB`, `computed_at`
- `campaign_stats_summary`: `campaign_id PK`, `session_count`, `encounter_count`, `per_character_stats JSONB`, `totals JSONB`, `chart_data JSONB`, `computed_at`

These are computed and upserted when an encounter ends. Alternatively, materialize them as PostgreSQL materialized views over `combat_events` — but this approach requires careful refresh scheduling.

---

## 16. `encounter_stats_summary` — Share Toggle Missing

**What's missing:** FR-22 says the encounter summary is DM-only with an optional share toggle. No `is_shared` boolean is documented.

**Why it matters:** The API endpoint `PATCH /encounters/:id/stats/share` has no column to write to.

**Proposed solution:** Add `is_shared BOOLEAN DEFAULT FALSE` to `encounter_stats_summary`.

---

## 17. `scribe_entries` — Status State Machine Undefined

**What's missing:** The lifecycle of a scribe entry (submitted → parsing → processed / ambiguous → resolved / skipped) is not defined. The relationship between `scribe_entries` and `pending_reviews` is not documented (no FK specified).

**Why it matters:** The Lambda that processes scribe entries needs to write a status that the frontend polls or receives via AppSync. Without a defined state machine, entries have no status field, and the UI can't show "processing," "resolved," or "pending clarification" states.

**Proposed solution:** Add to `scribe_entries`: `session_id UUID NOT NULL`, `campaign_id UUID NOT NULL`, `submitted_by UUID REFERENCES users(id)`, `raw_text TEXT NOT NULL`, `parsed_json JSONB NULLABLE`, `status ENUM('processing','processed','ambiguous','failed') NOT NULL DEFAULT 'processing'`, `submitted_at TIMESTAMP`. Add `scribe_entry_id UUID NOT NULL REFERENCES scribe_entries(id)` to `pending_reviews`, and add `status ENUM('pending','answered','skipped')`, `clarification_question TEXT`, `user_response TEXT NULLABLE`, `resolved_at TIMESTAMP NULLABLE`, `resolved_by UUID NULLABLE` to `pending_reviews`.

---

## 18. `session_events` — Event Type Enum Not Defined

**What's missing:** FR-07 defines the AI Scribe routing targets: inventory changes, currency changes, NPC introductions/updates, location updates, quest updates, faction standing changes, story events. The `session_events` table is described as "parsed events derived from scribe entries" but no `event_type` enum or payload schema is documented.

**Why it matters:** The session timeline (FR-09) renders events of different types differently. If `event_type` is a freeform string, clients can't reliably switch on it. If the payload structure varies per type and isn't documented, the Lambda and frontend will diverge.

**Proposed solution:** Define `event_type ENUM('inventory_change','currency_change','npc_introduced','npc_updated','location_updated','quest_updated','faction_standing_changed','story_event','combat_stat')` and a versioned `event_data JSONB` with a documented schema per type. Add `session_id UUID NOT NULL`, `scribe_entry_id UUID REFERENCES scribe_entries(id) NULLABLE` (null for manually-entered events), `created_at TIMESTAMP`.

---

## 19. `alerts` — Target User and Type Enum Missing

**What's missing:** FR-49 and FR-50 list specific alert types for players and DMs. The `alerts` table has no documented columns — critically, no `user_id` FK (who receives the alert), no `alert_type` enum, no `is_dismissed` flag, and no `navigates_to` path.

**Why it matters:** Alerts are per-user. Without `user_id`, there's no way to query "alerts for the current user." Without `alert_type`, the frontend can't render the correct icon or message template.

**Proposed solution:** Add to `alerts`: `campaign_id UUID NOT NULL`, `user_id UUID REFERENCES users(id) NOT NULL`, `alert_type ENUM('combat_starting','your_turn','concentration_check','death_save','condition_applied','rest_starting','scribe_update','removed_from_initiative','player_at_zero_hp','player_failed_death_saves','all_players_ready','ambiguous_scribe_entry')`, `title VARCHAR`, `message TEXT`, `navigates_to VARCHAR NULLABLE`, `metadata JSONB NULLABLE`, `is_dismissed BOOLEAN DEFAULT FALSE`, `created_at TIMESTAMP`, `dismissed_at TIMESTAMP NULLABLE`.

---

## 20. `npcs` — DM-Only Notes Field Not Documented

**What's missing:** FR-34 explicitly calls out "DM-only location notes." By extension, NPCs also need DM-only notes (standard D&D practice). The `npcs` table has no column spec at all, and this field in particular requires access-control-aware query logic.

**Why it matters:** If DM notes are stored in the same `notes` column as player-visible notes, the API must scrub them for non-DM responses. A separate column is cleaner and easier to enforce.

**Proposed solution:** Add two note fields to `npcs`: `notes TEXT NULLABLE` (visible to all members), `dm_notes TEXT NULLABLE` (returned only in DM responses). Apply the same pattern to `locations`.

---

## 21. `locations` — No Hierarchy Support

**What's missing:** Locations in D&D are naturally hierarchical (a room in a dungeon in a region). The schema has no `parent_location_id` self-reference.

**Why it matters:** The Scribe (FR-07) may receive entries like "you descend into the lower vault of Undermountain" — it needs to create a child location of an existing one. Without hierarchy, all locations are flat and context is lost.

**Proposed solution:** Add `parent_location_id UUID REFERENCES locations(id) NULLABLE` to `locations`. Limit nesting depth to 3 levels for MVP (no unbounded recursion). Also add `is_current_party_location BOOLEAN DEFAULT FALSE` for "where is the party now?" queries.

---

## 22. `faction_standings` — No Numeric Scale Defined

**What's missing:** FR-09 mentions faction standings but no scale is defined anywhere. The standing needs both a machine-readable numeric value and a human-readable label. There's also no `updated_by` or change history.

**Why it matters:** The Scribe (FR-07) must update faction standings from natural language ("the party's standing with the Harpers improved"). Without a defined scale, the AI doesn't know what values are valid, and the UI can't render a standing bar.

**Proposed solution:** Define a scale (e.g., -100 to +100) with labels: `hostile` (-100 to -60), `unfriendly` (-59 to -20), `neutral` (-19 to +19), `friendly` (+20 to +59), `allied` (+60 to +100). Add to `faction_standings`: `faction_id UUID NOT NULL`, `campaign_id UUID NOT NULL`, `standing_value INT NOT NULL DEFAULT 0`, `standing_label VARCHAR`, `updated_at TIMESTAMP`, `updated_by UUID REFERENCES users(id)`. Note that `faction_standings` appears to be per-campaign (party standing), not per-character — this should be documented explicitly.

---

## 23. No Rest State or Hit Dice Tracking Table

**What's missing:** FR-38 requires short rest hit dice spending (players choose how many dice to roll). Long rest restores HP to max and all spell slots. There's no table capturing rest history or in-progress rest state.

**Why it matters:** A short rest is a multi-step flow: the DM triggers it, players spend hit dice (each die use is a separate action), then the rest ends. If the player closes the app mid-rest, state must be recoverable. Without persistence, a reconnecting player has no idea what dice they've already spent.

**Proposed solution:** Add a `rest_events` table: `id UUID PK`, `campaign_id UUID NOT NULL`, `session_id UUID NULLABLE`, `rest_type ENUM('short','long') NOT NULL`, `status ENUM('active','completed') NOT NULL`, `started_at TIMESTAMP`, `ended_at TIMESTAMP NULLABLE`. Add a `hit_dice_spends` table: `id UUID PK`, `rest_event_id UUID NOT NULL`, `character_id UUID NOT NULL`, `dice_type VARCHAR` (e.g., `d8`), `dice_rolled INT`, `hp_recovered INT`, `created_at TIMESTAMP`.

---

## 24. No Audit Log / Combat Turn History

**What's missing:** `combat_events` tracks damage/healing/kills, but there's no log of turn management events: who ended their turn, when initiative order was changed, when conditions were applied. FR-22 (encounter summary) and any after-action review rely on being able to reconstruct what happened.

**Why it matters:** The encounter summary (MVP, healer of the match) needs accurate per-combatant damage data, which `combat_events` covers. But debugging incorrect state ("why does the app show it's Theron's turn?") requires a turn history log. Without it, disputes between players about turn order have no audit trail.

**Proposed solution:** Consider expanding `combat_events` to include `event_type ENUM('damage','healing','kill','turn_ended','initiative_set','condition_applied','condition_removed','concentration_changed','death_save','combatant_added','combatant_removed')` rather than adding a separate table. All combat events route through one log.

---

## 25. Cognito Post-Confirmation Trigger Not Architecturally Specified

**What's missing:** FR-31 uses Cognito for auth, but the mechanism for creating a `users` row in the application database on first sign-up is not described. Without a Cognito Lambda trigger (or a first-request "upsert me" endpoint), `users` rows are never created.

**Why it matters:** Every Lambda that resolves a JWT to a `users.id` FK will fail with a missing row on a user's first login.

**Proposed solution:** Document a Cognito Post-Confirmation Lambda trigger that writes the initial `users` row (`cognito_user_id`, `email`, `display_name`). This Lambda is part of the CDK stack and must be specified. Alternatively, implement an idempotent `POST /auth/profile` upsert called by the client on every app load — simpler but chattier.

---

## 26. Redis / ElastiCache Usage Pattern Undefined

**What's missing:** The architecture lists ElastiCache (Redis) for "Combat State" but never specifies what is stored there vs. Aurora, how the two stores stay in sync, or what happens on cache miss.

**Why it matters:** If combat state is in Redis during an active encounter but Aurora is the source of truth, there must be a defined flush-to-Aurora pattern (e.g., on turn end, on encounter end). If Redis is purely a write-through cache, that's architecturally different from it being the primary store during combat. Without this defined, implementations will vary and data loss on Redis eviction becomes a real risk.

**Proposed solution:** Define Redis as a write-through cache for the active encounter's hot state (combatant HP, turn pointer, round counter). Aurora is always the source of truth. On every mutation, write to both. On cache miss (reconnect, Redis eviction), read from Aurora. Document TTL strategy: active encounter keys expire 24 hours after encounter end.
