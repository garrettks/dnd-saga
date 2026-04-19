---
name: Structured timeline redesign
overview: Replace the AI-scribe + free-text `session_events` system with a structured, action-driven timeline that auto-logs Combat / Adventuring / Interaction events with linked entity chips. Add DM location selection with pre-authored interactable details, a check-driven reveal flow, and a first-class Interaction Scene container. Replace the current Campaign Assistant with a unified DM AI that has two modes ("Ask" RAG Q&A and "Narrate" structured-extract for non-combat world updates with draft/review/apply UX). Players retain their Character Advisor for personal-mechanics proposals only (no canon writing).
todos:
  - id: migrations
    content: "Migrations: 021 drop legacy scribe/timeline; 022 campaign_timeline_events + timeline_event_refs; 023 location_details (with quest_id hook) + party-wide reveals; 024 interaction_scenes + participants + npc_dispositions; 025 skill_check_requests (+ group_check) + results; 026 dm_narration_drafts + draft_proposals; 027 characters.inspiration + characters.passive_overrides; 028 character_conditions (Phase 2); 029 expand event_type whitelist with turn_advanced / opportunity_attack / transient_effect_applied|removed / ac_revealed (Phase 2)"
    status: pending
  - id: timeline_service
    content: "Build backend/src/services/timeline.ts emitTimelineEvent helper (refs, scene_id, originated_via, visibility) + AppSync publish + embedding indexer"
    status: pending
  - id: world_actions_service
    content: "Build backend/src/services/worldActions.ts: zod-validated action schemas (~19 kinds incl. grant/spend_inspiration; see §2 for the full list) + applyAction + bulk applyDraft (best-effort sequential). Shared by DM AI Narrate and direct DM endpoints."
    status: pending
  - id: dm_ai_routes
    content: "Build backend/src/routes/dmAi.ts: /ask (streaming RAG, replaces /dm-scribe/query) and /narrate (streaming extract that appends draft proposals) and /drafts CRUD + /drafts/:id/apply"
    status: pending
  - id: world_routes
    content: "New routes: timeline.ts, locationDetails.ts, interactionScenes.ts, skillCheckRequests.ts, dmAdjust.ts (out-of-combat HP/conditions/currency/loot). Strip player scribe + DM record from sessions.ts/dmScribe.ts."
    status: pending
  - id: wire_world_emits
    content: "Hook emitTimelineEvent into encounters.ts (combat actions), locations.ts (location_set, location CRUD), rest.ts (rest events), npcs.ts/quests.ts/factions.ts (CRUD -> dm_only events)"
    status: pending
  - id: campaign_context
    content: "Update services/campaignContext.ts to read campaign_timeline_events + interaction_scenes + npc_dispositions; drop scribe_entries / session_events / dm_scribe / dm_timeline reads"
    status: pending
  - id: appsync_keys
    content: "AppSync events + dispatch + invalidations: timeline.event_created, location.detail_*, scene.*, disposition.changed, skill_check.*, dm_draft.proposal_added, dm_draft.applied"
    status: pending
  - id: timeline_ui
    content: "Rewrite timeline page + TimelineView with category chips, entity filter, EntityChip-rendered summaries, DM per-entry visibility toggle (eye / edit / delete menu)"
    status: pending
  - id: entity_drawers
    content: "Extend EntityDrawer with new entity types: location_detail, spell, item, combatant, interaction_scene, character. Drawer-on-drawer stacking."
    status: pending
  - id: dm_gameplay_screen
    content: "Build DM gameplay screen layout: Location card (search/pick/create), Details panel (author + Run Check), Pending check requests, Scenes panel, Adjust panel (HP/condition/currency/loot), DM AI Narrate panel"
    status: pending
  - id: player_gameplay_screen
    content: "Build player gameplay screen: location summary + visible details with Request Check, scene banner pill (excluded if not participant), combat collapsible log drawer in CombatView"
    status: pending
  - id: scene_flow
    content: "Build interaction scene start dialog (PCs+NPCs+location+name) + active-scene context for DM AI extract + scene-end dialog (DM final summary). Banner pill for active scene (participants only)."
    status: pending
  - id: combat_log_drawer
    content: "Add collapsible live combat log drawer to CombatView; round summary header always visible; full action ticker on expand"
    status: pending
  - id: dm_ai_panel
    content: "Replace scribe/DmQueryMode -> assistant/DmAiPanel with Ask / Narrate mode toggle. Ask = existing RAG. Narrate = chat above + Draft Changes panel below; Apply All atomic; per-card edit/delete; draft persists across reloads."
    status: pending
  - id: delete_dead_scribe
    content: "Delete scribe routes/components/store fields/api endpoints + StartSessionDialog scribe-keeper select + player advisor's now-unused proposal types"
    status: pending
  - id: passive_scores
    content: "Compute passive scores (10 + skill mod) per PC via existing character derived stats; surface on Run Check dialog target rows; expose GET /campaigns/:id/party/passives endpoint"
    status: pending
  - id: group_check
    content: "Group check toggle on Run Check dialog; server resolves pass/fail by half-party-success rule; emits a single skill_check.resolved event with group flag in event_data"
    status: pending
  - id: inspiration
    content: "Add inspiration boolean to characters; widget on character chip in Adjust panel + on player CharacterSheet; grant/spend buttons; AI actions grant_inspiration / spend_inspiration; emits inspiration_granted / inspiration_spent events"
    status: pending
  - id: quest_hook_link
    content: "location_details.quest_id FK; Compile Reveal UI shows linked quest; revealing a detail with a quest also surfaces a quest hook card to players + emits quest_introduced if quest was hidden"
    status: pending
  - id: session_recap
    content: "Session end flow: 'Generate recap' button calls POST /sessions/:id/recap which uses DM AI Ask mode against that session's public timeline + active scenes + dispositions; result saved to sessions.summary; offered to DM as editable before save"
    status: pending
isProject: false
---

# Structured Timeline Redesign

## High-level shape

```mermaid
flowchart TB
    subgraph DM_Direct [DM direct controls]
        SetLoc[Set current location]
        AuthorDetail[Author location details]
        RunCheck[Run skill check]
        StartScene[Start interaction scene]
        EndScene[End scene + summary]
        StartCombat[Start encounter]
        CombatActions[Attack / save / cast / condition]
        AdjustPanel[Adjust HP / condition / currency / loot]
    end
    subgraph DM_AI [DM AI - replaces Campaign Assistant]
        AskMode[Ask mode: RAG Q&A read-only]
        NarrateMode[Narrate mode: chat]
        Draft[(dm_narration_drafts)]
        DraftPanel[Draft Changes panel]
        ApplyAll[Apply All]
    end
    subgraph PlayerActions [Player actions]
        ReqCheck[Request skill check]
        ManualNote[Personal manual note]
        SelfAdvisor[Character Advisor: own inventory/HP/notes only]
        UseItem[Use item: auto-apply + log]
    end
    DM_Direct --> Emitter[emitTimelineEvent / world action]
    PlayerActions --> Emitter
    NarrateMode --> Draft
    Draft --> DraftPanel
    DraftPanel -- DM edits/reorders --> Draft
    DraftPanel --> ApplyAll
    ApplyAll --> Emitter
    AskMode --> RAG[campaignContext + RAG]
    Emitter --> TL[(campaign_timeline_events)]
    Emitter --> Refs[(timeline_event_refs)]
    Emitter --> WorldDB[(NPCs / locations / quests / factions / dispositions)]
    WorldDB --> RAG
    TL --> Feed[Chronological Timeline view]
    TL --> RAG
    Feed --> Drawer[Tap entity chip -> EntityDrawer]
    ManualNote --> CharNotes[(characters.notes - unchanged)]
```

**Three event categories**: `combat`, `adventuring`, `interaction`. **Single timeline** with per-entry `visibility` (`public`|`dm_only`). **Party-wide knowledge model** for location detail reveals (any pass = everyone knows). **Manual personal notes** stay in `characters.notes` (unchanged), separate from the timeline.

---

## 1. Data model (new migrations)

### `021_drop_legacy_scribe_and_timeline.sql`
Drop: `scribe_entries`, `pending_reviews`, `scribe_destructive_confirmations`, `dm_scribe_entries`, `dm_timeline_events`, `session_events`. Drop scribe-keeper concept (`StartSessionDialog` keeper select, `scribeKeeperUserId` store field). Migrate / drop embedding rows referencing these (see [`backend/src/services/campaignEmbeddingWrites.ts`](backend/src/services/campaignEmbeddingWrites.ts) `indexScribeEntry`/`indexDmScribeEntry`).

### `022_campaign_timeline.sql`
- `campaign_timeline_events`
  - `id`, `campaign_id`, `session_id` (nullable for cross-session), `scene_id` FK -> `interaction_scenes` (nullable; populated for events that occurred inside a scene)
  - `category` CHECK (`combat`|`adventuring`|`interaction`)
  - `event_type` (`location_set`, `location_left`, `detail_revealed`, `scene_started`, `scene_note`, `scene_ended`, `disposition_changed`, `npc_introduced`, `npc_updated`, `quest_introduced`, `quest_updated`, `faction_changed`, `loot_awarded`, `currency_awarded`, `item_awarded`, `item_used`, `hp_adjusted`, `condition_applied`, `condition_removed`, `attack`, `damage`, `save`, `spell_cast`, `combatant_ko`, `combat_started`, `combat_ended`, `short_rest`, `long_rest`, `rest_completed`, `inspiration_granted`, `inspiration_spent`, `dm_note`) — Phase 2 migration 029 extends this whitelist with `turn_advanced`, `opportunity_attack`, `transient_effect_applied`, `transient_effect_removed`, `ac_revealed`.
  - `actor_user_id` (nullable), `actor_character_id` (nullable), `actor_combatant_id` (nullable)
  - `visibility` CHECK (`public`|`dm_only`)
  - `originated_via` (`dm_direct`|`dm_ai_narrate`|`player_action`|`system`) — used for the "via AI" pill in UI and analytics
  - `summary` TEXT (rendered template)
  - `event_data` JSONB (raw structured payload)
  - `occurred_at`, `created_at`
  - Indexes: `(campaign_id, occurred_at DESC)`, `(session_id, occurred_at)`, `(scene_id)`, `(category)`
- `timeline_event_refs`
  - `event_id` FK, `entity_type` (`npc`|`character`|`location`|`location_detail`|`enemy`|`combatant`|`item`|`spell`|`encounter`|`scene`|`faction`|`quest`), `entity_id` UUID nullable (null for unresolved label-only refs), `label` TEXT
  - Index `(entity_type, entity_id)`
- (Optional) round/turn grouping handled client-side via `event_data.round`/`turn`.

### `023_location_details.sql`
- `location_details`
  - `id`, `location_id`, `name` (visible label), `visible_summary` TEXT (always visible to players), `hidden_description` TEXT (gated), `skill` (`perception`|`investigation`|`arcana`|`history`|`nature`|`religion`|`insight`|`medicine`|`survival`|`other`), `dc` INT nullable, `revealed` BOOL DEFAULT false, `revealed_at` nullable, `revealed_by_event_id` FK nullable, `quest_id` FK nullable (optional quest hook), `order_index` INT, timestamps.
- Party-wide knowledge model — no per-character reveals table needed.
- `locations.is_current_party_location` already exists; we keep using it. When DM sets a new current location, server clears `is_current_party_location` on the previous location atomically.

### `024_interaction_scenes.sql`
- `interaction_scenes`
  - `id`, `campaign_id`, `session_id`, `location_id` (nullable, defaults to current party location), `name` (DM-set), `status` (`active`|`ended`), `started_at`, `ended_at`, `final_summary` TEXT (DM-authored at end). At most one active scene per campaign at a time.
- `interaction_scene_participants`
  - `scene_id`, `participant_type` (`character`|`npc`), `participant_id`. Composite PK. Used to gate visibility of scene events to non-participants.
- `npc_dispositions`
  - `npc_id`, `character_id` (nullable -> party-wide), `disposition` (`hostile`|`unfriendly`|`indifferent`|`friendly`|`helpful`), `updated_at`. Updated by DM AI Narrate or Adjust panel.

### `025_skill_check_requests.sql`
- `skill_check_requests`
  - `id`, `campaign_id`, `session_id`, `requester_user_id`, `target_kind` (`location_detail`|`scene`|`free`), `target_id` UUID nullable, `skill`, `note` TEXT, `status` (`pending`|`running`|`resolved`|`dismissed`), `dc` INT nullable, `group_check` BOOL DEFAULT false, `created_at`, `resolved_at`.
- `skill_check_results`
  - `request_id`, `character_id`, `total` INT, `d20` INT, `passed` BOOL, `submitted_at`. Reuses existing `dice.prompt` flow for the actual roll.

### `026_dm_narration_drafts.sql`
- `dm_narration_drafts`
  - `id`, `campaign_id`, `dm_user_id`, `session_id`, `scene_id` nullable (auto-attaches all proposals to the active scene if any), `chat_history` JSONB (full DM↔AI conversation for context across messages), `status` (`open`|`applied`|`discarded`), `created_at`, `applied_at`.
  - At most one `open` draft per `(campaign_id, dm_user_id)`. Auto-resumes if DM reloads.
- `dm_draft_proposals`
  - `id`, `draft_id` FK, `kind` (one of 17 action kinds, see Backend §3), `payload` JSONB (validated against the kind's zod schema), `summary` TEXT (human-readable line shown on the card), `proposed_refs` JSONB (entity refs the AI tried to attach), `unresolved_refs` JSONB (refs the AI used by name only that didn't match — DM resolves at apply time), `order_index` INT, `status` (`pending`|`edited`|`dismissed`|`applied`|`failed`), `error` TEXT nullable, `created_at`.

### `027_inspiration_and_passives.sql`
- `ALTER TABLE characters ADD COLUMN inspiration BOOLEAN NOT NULL DEFAULT false`.
- `ALTER TABLE characters ADD COLUMN passive_overrides JSONB DEFAULT '{}'::jsonb` — optional manual overrides for passive perception/investigation/insight (e.g. `{ "perception": 16 }`); when null/absent, server computes `10 + skill_mod` from existing derived stats. Most characters won't need overrides (Observant feat, magic items, etc. justify them).
- `ALTER TABLE location_details ADD COLUMN quest_id UUID REFERENCES quests(id) ON DELETE SET NULL` — already mentioned in 023; explicit here. When the detail is revealed, server checks for a linked quest and surfaces it.

### `028_character_conditions.sql` (Phase 2)
- `character_conditions`
  - `id` UUID PK, `character_id` FK -> `characters` (cascade), `condition` TEXT (e.g. `poisoned`, `blinded`, `prone` — same vocabulary as `combatant_conditions`), `source` TEXT nullable (free-form, e.g. "Spider venom", "Curse of Strahd"), `notes` TEXT nullable, `expires_at` TIMESTAMPTZ nullable (optional auto-clear), `applied_at` TIMESTAMPTZ DEFAULT NOW(), `applied_by_user_id` UUID nullable, `applied_via_event_id` FK -> `campaign_timeline_events` nullable.
  - Unique partial index on `(character_id, condition) WHERE expires_at IS NULL` so the same condition can't stack indefinitely; if you re-apply, server upserts and keeps the earliest `applied_at` (or replaces — see service notes).
  - Index `(character_id)` for cheap lookups when rendering the player CharacterSheet / DM Adjust panel.
- This is the **persistent** PC-condition store used outside combat. When an encounter starts, combat code does NOT migrate these into `combatant_conditions`; both tables coexist and the UI surfaces the union (CharacterSheet pulls `character_conditions`; CombatantCard pulls `combatant_conditions`). Conditions applied during combat stay scoped to that encounter unless the DM explicitly elevates them via the Adjust panel after combat ends.

### `029_expand_timeline_event_types.sql` (Phase 2)
- Drops the `event_type` CHECK constraint added by 022 and recreates it with the additional values: `turn_advanced`, `opportunity_attack`, `transient_effect_applied`, `transient_effect_removed`, `ac_revealed`.
- Pure constraint migration; no data backfill required.

---

## 2. Backend

### Strip + rename
- **Delete** [`backend/src/routes/scribe.ts`](backend/src/routes/scribe.ts).
- **Strip** scribe POST/parse paths from [`backend/src/routes/sessions.ts`](backend/src/routes/sessions.ts).
- **Replace** [`backend/src/routes/dmScribe.ts`](backend/src/routes/dmScribe.ts) with `backend/src/routes/dmAi.ts`:
  - `POST /v1/campaigns/:campaignId/dm-ai/ask` — streaming RAG Q&A (the existing `dm-scribe/query` logic).
  - `POST .../dm-ai/narrate` — streaming extract (see §3 below).
  - `GET / POST / DELETE .../dm-ai/drafts/:draftId?` — list/get/create/discard the DM's open draft.
  - `PATCH .../drafts/:draftId/proposals/:proposalId` — edit a proposal payload.
  - `DELETE .../drafts/:draftId/proposals/:proposalId` — dismiss a single proposal.
  - `POST .../drafts/:draftId/apply` — atomically apply all `pending`/`edited` proposals (best-effort sequential; per-proposal status returned).

### Core services
- **`backend/src/services/timeline.ts`** — `emitTimelineEvent({ campaignId, sessionId, sceneId?, category, eventType, actor, visibility, originatedVia, summary, data, refs })`. Inserts the event row, fans out into `timeline_event_refs`, publishes `timeline.event_created` (visibility-aware fanout — `dm_only` rows go only to DM sockets), and indexes embeddings.
- **`backend/src/services/worldActions.ts`** (new — central registry of every structured world mutation):
  - Zod schemas + `applyAction(action, ctx)` for the action kinds below. The original plan called for "17 kinds"; the implementation split a couple for clearer payload typing and ended up at **~19 kinds**. The splits are intentional and the system prompt for DM AI Narrate enumerates each `kind` explicitly. Action kinds:
    1. `log_event` — explicit free-text timeline entry with category + refs (catch-all)
    2. `update_npc_notes` — append/replace public NPC notes
    2b. `update_npc_dm_notes` — append/replace DM-only NPC notes (split from `update_npc_notes` so the DM AI can target one or the other unambiguously and Zod enforces the visibility-driven write path)
    3. `set_npc_disposition` — `{ npc_id, character_id?, disposition }`
    4. `create_npc` — `{ name, description?, location_id? }` -> stub NPC, emits `npc_introduced` (dm_only by default)
    5. `update_location` — `{ location_id, description?, notes? }`
    6. `reveal_location_detail` — `{ detail_id }` (party-wide; emits `detail_revealed` public event; if linked quest is hidden, also emits `quest_introduced`)
    7. `create_location_detail` — `{ location_id, name, visible_summary?, hidden_description?, skill?, dc?, quest_id? }`
    8. `set_current_location` — `{ location_id }` -> emits `location_left` (old) + `location_set` (new)
    9. `adjust_character_hp` — `{ character_id, delta, reason? }`
    10a. `apply_combatant_condition` / `remove_combatant_condition` — writes to `combatant_conditions`
    10b. `apply_character_condition` / `remove_character_condition` — writes to `character_conditions` (migration 028, Phase 2). Same condition vocabulary; the per-target split keeps payloads strictly typed (combatant ids vs. character ids vs. encounter context). The DM AI prompt lists both so it picks the right one based on whether an encounter is active.
    11. `award_currency` — `{ scope:'party'|'character', character_id?, cp?, sp?, ep?, gp?, pp? }`
    12. `award_item` — `{ character_id, name, quantity?, description? }`
    13. `update_quest_status` — `{ quest_id?, name? for create, status:'introduced'|'active'|'completed'|'failed' }`
    14. `adjust_faction_standing` — `{ faction_id, delta, reason? }`
    15. `log_rest` — `{ kind:'short'|'long', participants?:character_ids[], summary? }`
    16. `grant_inspiration` — `{ character_id, reason? }` -> sets `characters.inspiration=true`, emits `inspiration_granted` (Adventuring, public)
    17. `spend_inspiration` — `{ character_id, reason? }` -> sets `characters.inspiration=false`, emits `inspiration_spent` (Adventuring, public)
  - Each `applyAction` does the underlying DB mutation **and** calls `emitTimelineEvent` so the timeline auto-records the change. Action kinds that touch player-visible canon emit `public`; CRUD-style edits (description tweaks, dm_notes) emit `dm_only` so DM can selectively share later.
  - `bulkApply(draftId)` runs proposals in `order_index` order; per-proposal failures are recorded on `dm_draft_proposals.status='failed'` with `error`, but other proposals continue.
- **`backend/src/services/dmNarrationExtract.ts`** — orchestrates the streaming extract for `POST /dm-ai/narrate`:
  - Builds context: campaign world snapshot (NPCs / locations / quests / factions with ids), active scene (if any) + participants, recent timeline (last N events for continuity).
  - System prompt: instructs LLM to (a) emit `<action>{kind, payload, summary, refs}</action>` tags for any structured changes implied by the DM's narration, (b) use real entity ids from context whenever possible, (c) emit label-only refs when uncertain, (d) NEVER emit combat-mechanics actions (attack/damage rolls — those are for the encounter UI).
  - As tags stream out, validate against `worldActions` zod schema; resolve refs by name lookup against context; persist as `dm_draft_proposals` rows; publish `dm_draft.proposal_added` to the DM's socket so the Draft panel updates live.
  - The chat reply (text outside `<action>` tags) is shown as a normal AI response in the chat thread above the Draft panel.

### Direct DM endpoints (parallel to AI extract — fast paths)
- **`backend/src/routes/locations.ts`** — already has CRUD; add: `POST /:locationId/set-current` (clears previous + emits events), `POST /:locationId/details` + PATCH/DELETE for detail authoring, `POST /:locationId/details/:detailId/reveal` (party-wide). These share handlers with [`backend/src/routes/locationDetails.ts`](backend/src/routes/locationDetails.ts) (`locationDetailsNestedRouter`); the top-level `GET/POST .../location-details/locations/:locationId` + `PATCH/DELETE .../location-details/:detailId` routes remain supported as aliases for tools and older clients.
- **`backend/src/routes/interactionScenes.ts`** — `POST` (create scene), `POST /:id/end`, `POST /:id/note` (free-form scene note that emits `scene_note` event), `POST /:id/participants` (add/remove). When a scene is `active`, DM AI Narrate auto-attaches new proposals to it via `scene_id`.
- **`backend/src/routes/skillCheckRequests.ts`** — `POST` (player creates), `GET ?status=pending` (DM polling/list), `PATCH /:id/run` (DM sets DC + targets + group_check, fans `dice.prompt`), `POST /:id/results` (auto-collected from dice prompts), `POST /:id/compile-reveal` (DM picks which `location_details` to reveal + writes a brief narration -> emits `detail_revealed` for each + a single summary `dm_note` event).
- **`backend/src/routes/dmAdjust.ts`** — `POST /v1/campaigns/:campaignId/adjust` with `{ kind, ... }` body. Thin wrapper around `worldActions.applyAction` for: `adjust_character_hp`, `apply_condition`, `remove_condition`, `award_currency`, `award_item`, `grant_inspiration`, `spend_inspiration`. Used by the DM Adjust panel.
- **`backend/src/routes/party.ts`** (new): `GET /v1/campaigns/:campaignId/party/passives` — returns `[{ characterId, name, inspiration, passive: { perception, investigation, insight, ...others } }]` for the Run Check dialog. Server computes `10 + skill_modifier + (proficiency if proficient) + override` from the existing character derived stats (migration 014) and `passive_overrides` (migration 027).
- **`backend/src/routes/sessions.ts`** — add `POST /v1/campaigns/:campaignId/sessions/:sessionId/recap`: gathers all `public` timeline events for that session + scene final summaries + disposition deltas + quest status changes, sends to DM AI Ask provider with a recap prompt, returns the streamed draft for DM to edit before saving to `sessions.summary`.
- **`backend/src/routes/timeline.ts`** — `GET /v1/campaigns/:campaignId/timeline` with filters `category`, `entityType+entityId`, `sessionId`, `sceneId`, cursor pagination. DM gets all rows; players are filtered to (`visibility='public'` AND (NOT `scene_id` OR scene participant)).

### Wiring `emitTimelineEvent` into existing routes
- [`backend/src/routes/encounters.ts`](backend/src/routes/encounters.ts) — every attack / save / damage / condition apply / condition remove / spell cast / combatant KO / combat start / combat end emits a `combat` event with refs to combatants, spells, items, encounter. **Phase 2 extends this** to also emit: `turn_advanced` (round/initiative changes — round, turn order, active combatant ref), `opportunity_attack` (when an opportunity offer resolves into a triggered attack — wraps the underlying `attack` event with a parent ref), `transient_effect_applied` / `transient_effect_removed` (combat-scoped buffs/debuffs that aren't full conditions, e.g. Bardic Inspiration die, Bless, concentration aura — payload includes `effect_name`, `source_combatant_id`, `expires_at_round`), and `ac_revealed` (when the DM toggles `combatants.ac_visible` for a target — payload includes `combatant_id`, `ac`). These give CombatLogDrawer (Phase 6) a complete narrative without re-querying realtime channels.
- [`backend/src/routes/rest.ts`](backend/src/routes/rest.ts) — short/long rest start/end + per-character HP/HD recovery emit Adventuring events.
- [`backend/src/routes/npcs.ts`](backend/src/routes/npcs.ts), [`backend/src/routes/quests.ts`](backend/src/routes/quests.ts), [`backend/src/routes/factions.ts`](backend/src/routes/factions.ts) — CRUD writes auto-emit `dm_only` events of type `npc_updated` / `quest_updated` / `faction_changed`. DM can flip to `public` from the timeline UI when ready to reveal.
- [`backend/src/routes/characterPersonal.ts`](backend/src/routes/characterPersonal.ts) — `use item` action emits `item_used` (Adventuring; or Combat if `current_mode='combat'`) with item ref + character ref. Currency and HP changes from existing player actions also emit events.

### Context for DM Ask mode
- [`backend/src/services/campaignContext.ts`](backend/src/services/campaignContext.ts) — replace `session_events` / `scribe_entries` / `dm_scribe_entries` / `dm_timeline_events` reads with `campaign_timeline_events` (all visibility for DM Ask) + `interaction_scenes` (with final summaries) + `npc_dispositions`. Result: Ask mode automatically sees everything Narrate has logged.

### AppSync events (add)
`timeline.event_created`, `timeline.event_updated`, `timeline.event_visibility_changed`, `location.detail_added`, `location.detail_revealed`, `location.set_current`, `scene.started`, `scene.note_added`, `scene.ended`, `disposition.changed`, `skill_check.requested`, `skill_check.started`, `skill_check.result_submitted`, `skill_check.resolved`, `dm_draft.proposal_added`, `dm_draft.proposal_updated`, `dm_draft.applied`, `npc.introduced`. Update [`frontend/src/lib/appsync.ts`](frontend/src/lib/appsync.ts) dispatch + [`frontend/src/lib/queryClient.ts`](frontend/src/lib/queryClient.ts) invalidation keys.

---

## 3. Frontend

### Timeline view (rebuild)
- Rewrite [`frontend/src/app/campaigns/[campaignId]/timeline/page.tsx`](frontend/src/app/campaigns/[campaignId]/timeline/page.tsx) and [`frontend/src/components/timeline/TimelineView.tsx`](frontend/src/components/timeline/TimelineView.tsx) to a single chronological feed, newest-first, with:
  - Category chip filters (Combat / Adventuring / Interaction).
  - Session collapsible groupings (current session expanded by default).
  - Scene collapsibles within Interaction (a `scene_started`...`scene_ended` block renders as one card with sub-events nested).
  - Entity filter pill ("Filter: Mira") with an entity-search dropdown — pulls from `timeline_event_refs`.
  - Search-by-text on `summary`.
- New `TimelineEvent.tsx` renders `summary` text with inline `EntityChip` tokens parsed from `timeline_event_refs`. Tap chip -> `EntityDrawer`.
- DM-only controls per row (kebab menu): "Hide from players", "Edit summary", "Delete event", "Change category".
- Subtle "via DM AI" pill on entries with `originated_via='dm_ai_narrate'`.

### EntityDrawer
- Extend [`frontend/src/components/timeline/EntityDrawer.tsx`](frontend/src/components/timeline/EntityDrawer.tsx) to handle: NPC, Character, Location, Location Detail, Spell, Item, Combatant, Encounter, Interaction Scene, Faction, Quest. Each drawer shows the entity's summary + a "Recent activity" list pulled from `timeline_event_refs` so you can jump from "Mira" to every event involving her. Tapping a chip inside a drawer opens a stacked drawer (pop on close).

### Top banner (`TopModeBanner.tsx`)
- Always shows: campaign mode (Adventuring / Combat / Rest) + current location name.
- During Combat: round + initiative.
- During active Scene: secondary pill "In scene: Bargaining with Mira" — visible **only to scene participants and the DM**.
- Tap location -> opens location picker modal. Tap scene -> opens scene panel.

### DM gameplay screen (`gameplay/page.tsx`, `mode='adventuring'`)
A two-column layout (or stacked on mobile):

**Left column — World controls**
- **Location card**: search-and-pick from campaign locations (`locations.list` with name/description fuzzy match), "Create new" inline (POST `/locations` then auto-set current). Shows breadcrumb (parent chain), description, visible details list with reveal status, and a "Set current" button.
- **Details panel**: list of authored details with skill+DC pills. Author button -> dialog (name, visible_summary, hidden_description, skill, dc, optional quest link). "Run check" per detail -> Run Check dialog (see below). "Reveal without check" button -> emits `detail_revealed` directly.
- **Pending check requests**: card listing player requests (player + character + suggested skill + note). Tap -> opens Run Check dialog pre-filled.
- **Active scene panel**: if a scene is active, shows participants chips + "End scene" button. Otherwise: "Start interaction scene" button (modal: pick PCs, pick NPCs, location auto-fills current, name).
- **Adjust panel** (collapsible): pick character -> Damage / Heal / Add condition / Remove condition / Award currency / Award item. Each action calls `dmAdjust` route, applies, and logs.

**Right column — DM AI**
- Replaces the current DmQueryMode. Header has two-mode toggle: **Ask** | **Narrate**.
- **Ask mode**: existing streaming RAG, output below.
- **Narrate mode**: chat input at top streams to `/dm-ai/narrate`. Below the chat, a **Draft Changes panel** lists `dm_draft_proposals` cards in order; each card shows kind icon + summary + payload preview + entity ref chips (with "unresolved" warning chip for unmatched entity names). Per-card actions: Edit (inline form per kind), Dismiss, Reorder (drag).
- Sticky footer of Narrate panel: "Discard draft" + "Apply All" buttons. Apply All disabled if any unresolved refs remain (DM must resolve via inline picker — link existing entity / create new / leave plain text).
- Draft auto-persists; reload restores the open draft.

### Run Check dialog
- Triggered from a location detail "Run check" button or from an inbound player request.
- Fields: Skill (dropdown), DC (auto-fills from detail or DM enters), Targets (multi-select PCs; defaults to all party or just the requester), **Group check** toggle (PHB rule: half-or-more pass = whole party succeeds; server resolves and emits a single grouped result), optional "Reveal-without-check" shortcut.
- **Passive score column**: each target row shows `Passive {skill}: NN` pulled from `GET /party/passives`. Rows with `passive >= DC` get a green "Auto-pass" badge; DM can tap "Skip rolls — use passives" to resolve instantly without prompting any dice. Lets DM bypass trivial checks.
- **Inspiration indicator**: target rows show a star icon if the PC currently has inspiration; player-side, the dice prompt UI lets them spend it for advantage on this roll (existing `DicePromptSheet` extension; sets `event_data.inspiration_spent=true` and emits `inspiration_spent` event alongside the roll result).
- "Send rolls" -> POST `/skill-check-requests/:id/run` (creating one if from button) -> server fans `dice.prompt` to each target via existing pipeline.
- Live result ticker as `skill_check.result_submitted` events arrive.
- When all results in (or DM clicks "Resolve now"), DM gets a **Compile Reveal** view: list of unrevealed details for the current location with checkboxes + a one-line narration field + a **Grant Inspiration** button per PC (great clever-roleplay reward; emits `inspiration_granted`). Submit -> emits `detail_revealed` for each + a single `dm_note` summary event (Adventuring, public). If any revealed detail has a `quest_id` and the quest is not yet `introduced/active`, server auto-emits `quest_introduced` so players see the hook.

### Interaction scene flow
- DM taps "Start interaction scene" -> dialog (PCs + NPCs + name; location defaults to current).
- Scene becomes active; banner pill appears for participants + DM.
- DM uses the **DM AI Narrate** panel as primary surface — every proposal generated while a scene is active automatically gets `scene_id` set.
- DM can also use Adjust panel directly during a scene; those events also tag with `scene_id`.
- "End scene" -> dialog asks DM for a final one-line summary -> emits `scene_ended` with summary; scene becomes a single rolled-up timeline card whose body shows all sub-events as nested rows.
- **Non-participants** see nothing of the scene — its events are filtered out of their timeline view, no banner pill. After the scene ends, only the rolled-up `scene_ended` summary becomes public if DM toggles its visibility to `public`; sub-events stay scene-scoped (visible only to participants).

### Player gameplay screen (`mode='adventuring'`)
- Removes `ScribePanel`.
- **Location card**: name + description + visible details list. Each detail row has "Request check" button (auto-fills detail's suggested skill, lets player override + add note).
- **Pending check status**: shows player's own outstanding requests with status (pending / running / resolved).
- **Personal notes**: existing `characters.notes` editor (unchanged).
- **Character Advisor**: stays for personal mechanics (inventory / HP / notes proposals on own character). **No timeline-event proposals.** Update system prompt to remove canon-writing guidance.
- `DicePromptSheet` (already present in layout) handles incoming rolls.

### Combat live log (collapsible)
- Add to [`frontend/src/components/combat/CombatView.tsx`](frontend/src/components/combat/CombatView.tsx): a collapsible "Combat Log" drawer at the bottom (closed by default). Always-visible header shows: "Round 3 · Mira's turn · last: Bob hit Goblin for 7".
- Expand -> ticker of all `combat` category events for the active encounter, grouped by round, with EntityChip rendering. Same data as Timeline view but scoped to current `encounter_id`.

### Combat + scene coexistence
- Combat owns the screen as today (`gameplay/page.tsx` switches to `DmCombatPanel`/`CombatView` when `mode='combat'`).
- If a scene is active during combat (e.g. mid-fight parley), the combat view shows a collapsible **Scene panel** with a "Switch to Narrate" shortcut that opens the DM AI Narrate panel as a side sheet without leaving combat.

### Item use (player-driven, auto-apply)
- Item "Use" button in inventory directly calls a new `POST /characters/:id/items/:itemId/use` endpoint -> `worldActions.applyAction({ kind: 'item_used', ... })`. Healing potion auto-heals HP, charges decrement, event emitted.
- DM sees it in the timeline; no approval gate. DM can post-hoc edit/delete the event if a player abuses it.

### Out-of-combat HP / conditions / currency / loot — DM Adjust panel
- New [`frontend/src/components/campaign/DmAdjustPanel.tsx`](frontend/src/components/campaign/DmAdjustPanel.tsx) on the DM gameplay screen.
- Each character chip shows: name, HP bar, conditions (sourced from `character_conditions` — migration 028), **inspiration star** (filled if true; tap to grant/spend).
- Tap character chip -> popover with: **Damage** (delta + type), **Heal** (delta), **Add/Remove condition** (writes via `apply_character_condition` / `remove_character_condition` to `character_conditions` when out of combat; routes through `apply_combatant_condition` against the active combatant row when an encounter is in progress), **Award currency** (cp/sp/ep/gp/pp), **Award item** (name + quantity + optional description), **Grant inspiration** (with optional reason), **Spend inspiration**.
- Submits to `dmAdjust` route -> `worldActions.applyAction` -> auto-emits the appropriate timeline event (Adventuring or Combat depending on current mode).
- Same actions are available via the DM AI Narrate path; this panel is the fast button-driven alternative.

### Inspiration + conditions on player CharacterSheet
- Add a small inspiration star to [`frontend/src/components/character/CharacterSheet.tsx`](frontend/src/components/character/CharacterSheet.tsx) header — read-only display of `characters.inspiration`.
- Render the player's active conditions (chips with name + optional source/expiry tooltip) on the CharacterSheet, sourced from `character_conditions` via `GET /v1/campaigns/:campaignId/characters/:characterId/conditions` (added in Phase 2 alongside the table). Updates live through the `condition_applied` / `condition_removed` AppSync events.
- During a `dice.prompt`, if the PC has inspiration and the prompt is a `check`/`save`/`attack`, the [`frontend/src/components/combat/DicePromptSheet.tsx`](frontend/src/components/combat/DicePromptSheet.tsx) shows a "Spend inspiration for advantage" toggle. On submit with toggle on, server applies advantage to the roll resolution AND emits `inspiration_spent`.

### Quest hook on detail reveal
- When a player sees a freshly revealed detail that has a linked quest, the location card briefly highlights the detail and shows a small "New quest hook" banner with the quest name. Tap -> opens the quest drawer (existing `EntityDrawer` quest type).
- Timeline shows two grouped events: `detail_revealed` and (if the quest moved from hidden to introduced) `quest_introduced`, both linked.

### Session recap
- On [`frontend/src/components/campaign/CampaignCompletePanel.tsx`](frontend/src/components/campaign/CampaignCompletePanel.tsx) and the session-end button in [`frontend/src/components/campaign/StartSessionDialog.tsx`](frontend/src/components/campaign/StartSessionDialog.tsx) end-session flow: add **"Generate recap with AI"** button.
- Calls `POST /sessions/:id/recap` -> streams a recap into a textarea the DM can edit. Save -> persists to `sessions.summary`. Skip -> session ends without a summary.
- Recap includes: narrative summary of public events, scenes opened/closed, dispositions changed, quests advanced, items gained, notable rolls (crits, KOs).

### Notes (unchanged)
- `characters.notes` editor stays as the manual personal-notes surface in `CharacterSheet.tsx`.

### Deletions
- Delete: `frontend/src/components/scribe/ScribePanel.tsx`, `DmRecordMode.tsx`, `DmQueryMode.tsx`, `ClarificationDrawer.tsx`. Move only the streaming UI bits worth preserving into `DmAiPanel`.
- Remove from [`frontend/src/lib/api.ts`](frontend/src/lib/api.ts): `scribe.*`, `dmScribe.list/submit/events`. Add: `dmAi.ask/narrate/drafts/applyDraft`, `timeline.list`, `locationDetails.*` (may call either nested `locations/:locationId/details/*` or top-level `location-details/*` — prefer nested URLs to match §2), `interactionScenes.*`, `skillCheckRequests.*`, `dmAdjust`.
- Remove from [`frontend/src/store/index.ts`](frontend/src/store/index.ts): `scribeKeeperUserId` + related actions. Add: `activeSceneId`, `pendingCheckRequestCount`, `dmDraftId`.
- Remove timeline-event-proposal types from `CharacterAdvisorPanel.tsx` (action stays as inventory/HP/notes proposals only).

---

## 4. Detailed flow walkthroughs (button by button)

### 4.1 DM sets a new location
1. DM taps location pill in `TopModeBanner` -> location picker modal opens.
2. Modal shows search input + recent locations + "Create new".
3. DM picks "Yawning Portal" -> `POST /locations/:id/set-current`.
4. Server: clears `is_current_party_location` on previous, sets on new, emits two events: `location_left` (old, public, Adventuring) + `location_set` (new, public, Adventuring) with `refs: [{location, prev_location}]`.
5. AppSync `location.set_current` -> all clients invalidate location queries; banner updates everywhere.
6. DM gameplay screen now shows the new location card with its visible details.

### 4.2 DM authors a location detail mid-play
1. DM in location card -> "Add detail" -> dialog (name, visible summary, hidden description, skill, DC, optional quest link).
2. `POST /locations/:id/details` -> insert + emit `dm_note` event (Adventuring, dm_only) "DM added detail: Mounted bear head".
3. Detail appears in the visible details list immediately for players (its `visible_summary` is public; `hidden_description` is gated until reveal).

### 4.3 Player requests a perception check on a detail
1. Player taps detail row -> "Request check" -> dialog auto-fills detail's suggested skill (Perception); player can override and add a note ("I focus on the bear's eyes").
2. `POST /skill-check-requests` with `target_kind='location_detail'`, `target_id=<detail_id>`, `skill='perception'`.
3. AppSync `skill_check.requested` -> DM's "Pending check requests" card pings.

### 4.4 DM runs the check
1. DM taps the request -> Run Check dialog opens, pre-filled with detail's DC, targets defaulted to requester.
2. DM optionally enables Group check, adds more targets (whole party).
3. "Send rolls" -> `PATCH /skill-check-requests/:id/run` -> server fans `dice.prompt` to each target.
4. Each player's `DicePromptSheet` shows the prompt; player rolls (auto or manual) and submits.
5. Results stream back via `skill_check.result_submitted`; DM dialog shows live tickertape with pass/fail badges.
6. When complete (or DM clicks "Resolve now"), Compile Reveal view appears: checkboxes for unrevealed details on this location + one-line narration field.
7. DM picks "Mounted bear head" + "Hidden compartment" + writes "You spot a faint glimmer behind the bear's eye."
8. Submit -> `POST /skill-check-requests/:id/compile-reveal` -> server emits `detail_revealed` events for each + a `dm_note` summary event with the narration. All public.
9. Player location card refreshes with newly revealed `hidden_description` text. Timeline shows the reveal.

### 4.5 DM starts an interaction scene + narrates
1. DM taps "Start interaction scene" -> picks PCs (Mira, Bob) + NPCs (Mira_NPC=shop owner) + name "Bargaining with the shop owner".
2. `POST /interaction-scenes` -> emits `scene_started` (Interaction, public to participants only). Banner pill appears for participants + DM.
3. DM opens the **Narrate** tab in the DM AI panel and types: "The party walks into the shop. Bob compliments her wares. Shivsy calls her a half-breed and she becomes furious. They leave without buying anything."
4. AI streams reply text into chat ("Got it — captured the following changes…") plus action tags. Live, the Draft panel populates with cards:
   - `log_event` (Interaction): "Party met the shop owner; Bob complimented her wares."
   - `log_event` (Interaction): "Shivsy insulted the shop owner by calling her a half-breed."
   - `set_npc_disposition`: shop owner -> Shivsy = `hostile`
   - `set_npc_disposition`: shop owner -> party = `unfriendly`
   - `update_npc_dm_notes`: shop owner — append "Refuses to sell to the party until amends are made."
5. DM edits the second `log_event` to soften the wording. DM dismisses one disposition card he doesn't agree with. DM types a follow-up: "Actually Bob smoothed it over with an apology" -> AI appends: `set_npc_disposition`: shop owner -> party = `indifferent`.
6. DM hits **Apply All**. Server runs proposals sequentially; each calls `worldActions.applyAction` which mutates the respective table AND emits a timeline event tagged with the active `scene_id`. Per-proposal status returned.
7. DM ends the scene -> dialog "Final summary?" -> "The party recovered from a rough start with the shop owner; she'll deal with them but not Shivsy." -> emits `scene_ended` with summary.
8. Timeline shows a collapsible "Bargaining with the shop owner" card with all sub-events nested. Non-participants saw nothing during the scene; if DM toggles the rolled-up card to public, they see only the final summary.

### 4.6 Combat
1. DM taps "Start encounter" -> existing `StartEncounterDialog` -> "Combat" mode + add enemies via `EnemySetupStep`.
2. `POST /encounters` -> creates encounter, sets `current_mode='combat'`, emits `combat_started` event with refs to enemies + location.
3. All clients flip to combat layout. Banner shows round/turn.
4. Initiative -> attacks -> saves -> damage -> conditions: each existing endpoint in [`backend/src/routes/encounters.ts`](backend/src/routes/encounters.ts) now calls `emitTimelineEvent` with the Combat category, the action data, and refs to combatants/spells/items.
5. Players see the live ticker in the **collapsible Combat Log** drawer at the bottom of `CombatView`. Round-grouped; expand to see full detail.
6. KO -> `combatant_ko` event (public). Combat end -> `combat_ended` event (DM optionally types outcome line; otherwise auto-summary "Encounter ended after 4 rounds").
7. After combat: DM can switch back to Adventuring and use Narrate to clean up: "We looted 30gp and a healing potion." -> AI proposes `award_currency` + `award_item` -> Apply All.

### 4.7 Player uses an item
1. Player opens inventory, taps potion -> "Use".
2. `POST /characters/:id/items/:itemId/use` -> `worldActions.applyAction({ kind:'item_used', ... })` resolves the item:
   - Healing potion: rolls 2d4+2 (or fixed avg per server-side rules), increases `current_hp`, decrements quantity.
   - Charges item: decrements charges, applies effect.
3. Emits `item_used` event (Adventuring or Combat depending on `current_mode`) with refs to item + character.
4. DM sees event in timeline; can edit/delete if abused.

### 4.8 DM adjusts HP / awards loot out of combat (trap, chest)
1. DM opens Adjust panel, taps Mira's chip -> "Damage" -> 8 hp + reason "Spike trap".
2. `POST /adjust` with `{ kind:'adjust_character_hp', character_id, delta:-8, reason:'Spike trap' }` -> `worldActions.applyAction` updates character HP and emits `hp_adjusted` event (Adventuring, public, refs to character).
3. Player's character sheet refreshes via existing realtime; timeline shows the event.
4. Same flow for "Award currency" -> `award_currency` action.

### 4.9 Player asks the AI to help draft a character note (no canon)
1. Player opens Character Advisor -> chats: "Update my notes to say I'm suspicious of the shop owner."
2. AI proposes `append_notes` action -> Player taps Apply -> `characters.notes` updated. No timeline event, no DM involvement.
3. The advisor will NOT propose timeline events — system prompt is scoped to character mechanics only.

### 4.10 DM corrects a published timeline event
1. DM in Timeline view taps kebab on an event -> "Edit summary" or "Hide from players" or "Delete".
2. `PATCH /timeline-events/:id` -> updates row + emits `timeline.event_updated` / `timeline.event_visibility_changed`.
3. All clients re-render.

---

## 5. 5e mechanics covered (all first-class in the plan)

- **Disposition scale** (PHB `hostile/unfriendly/indifferent/friendly/helpful`) — `npc_dispositions` table + AI action `set_npc_disposition` + Adjust panel.
- **Passive scores** (10 + skill mod, with optional manual overrides) — migration 027 + `GET /party/passives` + Run Check dialog auto-pass badges + "Skip rolls — use passives" shortcut.
- **Group checks** (half-party-success rule) — `skill_check_requests.group_check` + dialog toggle + server-side resolution.
- **Inspiration** — `characters.inspiration` boolean + `grant_inspiration` / `spend_inspiration` actions + Adjust panel star + CharacterSheet display + DicePromptSheet "spend for advantage" toggle + Compile Reveal "Grant inspiration" button.
- **Quest hooks attached to details** — `location_details.quest_id` FK + auto-`quest_introduced` on reveal + "New quest hook" banner on player location card.
- **Session recap** — `POST /sessions/:id/recap` + "Generate recap with AI" button on session end + DM-editable draft saved to `sessions.summary`.
- **Combat-outside-encounter quick rolls** — existing [`DmPromptLauncher`](frontend/src/components/campaign/DmPromptLauncher.tsx) kept accessible from the new gameplay screen for ad-hoc "give me a Dex save" without going through the structured skill-check-request flow.
- **Travel events** — handled organically by DM AI Narrate: "party traveled 3 days to Neverwinter and rested" -> AI proposes `set_current_location` + `log_rest` + a `log_event` for the journey. No special travel UI.

---

## 6. Order of work (for execution)

1. **Migrations 021–027** + new `services/timeline.ts` + new `services/worldActions.ts` (~19 zod schemas + applyAction registry, including grant/spend_inspiration; full list in §2). Migrations 028 (character_conditions) and 029 (event_type whitelist extension) plus their wiring land in Phase 2.
2. **Backend routes**: `dmAi.ts` (ask + narrate + drafts), `timeline.ts`, `locationDetails.ts` (with quest_id), `interactionScenes.ts`, `skillCheckRequests.ts` (with group_check), `dmAdjust.ts` (incl. inspiration), `party.ts` (passives), `sessions.ts` (recap endpoint). Strip old scribe routes.
3. **Wire `emitTimelineEvent`** into `encounters.ts`, `locations.ts`, `rest.ts`, `npcs.ts`, `quests.ts`, `factions.ts`, `characterPersonal.ts` (item use).
4. **`services/dmNarrationExtract.ts`** + system prompt for Narrate mode (knows about all 17 actions).
5. **AppSync**: add new event types in [`backend/src/events.ts`](backend/src/events.ts) + dispatch in [`frontend/src/lib/appsync.ts`](frontend/src/lib/appsync.ts) + invalidations in [`frontend/src/lib/queryClient.ts`](frontend/src/lib/queryClient.ts). Includes `inspiration_granted/spent`, `quest_introduced`.
6. **Frontend timeline rebuild**: page + TimelineView + TimelineEvent + EntityChip + EntityDrawer extensions.
7. **DM gameplay screen**: location card, details panel (with quest link picker), pending requests, scenes panel, Adjust panel (with inspiration controls).
8. **DM AI panel**: Ask/Narrate toggle, chat, Draft Changes panel, Apply All.
9. **Player gameplay screen** + Run Check dialog (passive auto-pass badges, group check toggle, inspiration star) + Compile Reveal view (Grant Inspiration button) + quest-hook banner.
10. **Combat log drawer** in `CombatView`.
11. **Banner updates** + scene visibility gating.
12. **Item use** auto-apply + event emit.
13. **Inspiration UI**: CharacterSheet star + DicePromptSheet "spend for advantage" toggle.
14. **Session recap**: end-session "Generate recap with AI" button + editable draft -> `sessions.summary`.
15. **Delete** scribe code, store fields, api endpoints; tighten `CharacterAdvisorPanel` system prompt.

---

## 7. Execution playbook (fresh-chat-per-phase)

This plan is split into **6 self-contained phases**. Each phase ships a coherent vertical slice that builds and runs on its own. Open a new chat for each phase to keep context windows fresh; paste the kickoff prompt from the phase's "Kickoff prompt" block; the agent reads everything else from this plan file.

### Conventions for every phase
- **Source of truth**: this plan file at `.cursor/plans/structured_timeline_redesign_6f9ad989.plan.md`. If the plan and existing code disagree, the plan wins (we're rewriting on purpose).
- **Migrations**: write SQL files in `backend/migrations/` numbered as specified; run via `backend/scripts/migrate.ts`. Migrations are forward-only (no down migrations in this repo).
- **Build/typecheck**: `cd backend && npm run build` and `cd frontend && npm run build`. Both must pass before declaring a phase done.
- **Commit style**: short imperative summary (see existing repo style — e.g. "Add structured timeline events service"). One commit per phase minimum; multiple commits per phase are fine.
- **AppSync events**: every new event type added in [`backend/src/events.ts`](backend/src/events.ts) MUST have a matching dispatch case in [`frontend/src/lib/appsync.ts`](frontend/src/lib/appsync.ts) and an invalidation entry in [`frontend/src/lib/queryClient.ts`](frontend/src/lib/queryClient.ts) within the same phase.
- **Don't break the running app between phases**: each phase's "Definition of done" requires the dev server to start (`npm run dev` in both folders) without runtime errors and existing flows (auth, character sheet, combat) to still function. New routes/UI may be unused after their backend phase; that's expected.
- **No subagent dispatch from inside a phase chat** unless the plan explicitly says so; phases are sized to fit one chat directly.

### Phase 1 — Backend foundation: data model + services + emit wiring

**Scope**
- Migrations 021–027 (drop legacy scribe; campaign_timeline_events + refs; location_details + quest_id; interaction_scenes + participants + dispositions; skill_check_requests + results; dm_narration_drafts + draft_proposals; characters.inspiration + passive_overrides).
- New service [`backend/src/services/timeline.ts`](backend/src/services/timeline.ts) with `emitTimelineEvent`.
- New service [`backend/src/services/worldActions.ts`](backend/src/services/worldActions.ts) with all 17 zod schemas + `applyAction` + `bulkApply`.
- Wire `emitTimelineEvent` into existing routes: [`backend/src/routes/encounters.ts`](backend/src/routes/encounters.ts), [`backend/src/routes/locations.ts`](backend/src/routes/locations.ts), [`backend/src/routes/rest.ts`](backend/src/routes/rest.ts), [`backend/src/routes/npcs.ts`](backend/src/routes/npcs.ts), [`backend/src/routes/quests.ts`](backend/src/routes/quests.ts), [`backend/src/routes/factions.ts`](backend/src/routes/factions.ts), [`backend/src/routes/characterPersonal.ts`](backend/src/routes/characterPersonal.ts) (item_used).
- Add new event types in [`backend/src/events.ts`](backend/src/events.ts) (server-side publishers only; frontend dispatch comes in Phase 3).
- Delete [`backend/src/routes/scribe.ts`](backend/src/routes/scribe.ts) and strip player-scribe paths from [`backend/src/routes/sessions.ts`](backend/src/routes/sessions.ts) (keep session create/end/summary).
- Update [`backend/src/services/campaignEmbeddingWrites.ts`](backend/src/services/campaignEmbeddingWrites.ts): remove `indexScribeEntry` / `indexDmScribeEntry`; add `indexTimelineEvent`.

**Out of scope** (do not touch this phase): any new HTTP routes, frontend, DM AI Narrate extract logic.

**Definition of done**
- All 7 migrations apply cleanly on a fresh DB.
- `npm run build` passes in `backend/`.
- Manual smoke: hit an existing endpoint that now emits (e.g. set HP via existing route) and verify a row lands in `campaign_timeline_events`.
- App dev server starts; existing flows (login, character sheet, start combat, take an attack) still work end-to-end.

**Known deferrals to Phase 2** (all originally written into Phase 1 but pulled forward as Phase 2 work — Phase 1 ships with stubs):
- `worldActions.applyAction` for `apply_character_condition` / `remove_character_condition` throws "not implemented"; the persistent `character_conditions` table is added in migration 028 (Phase 2). Combatant condition writes are fully wired.
- The `event_type` CHECK on `campaign_timeline_events` does not yet include `turn_advanced`, `opportunity_attack`, `transient_effect_applied|removed`, `ac_revealed`. Migration 029 (Phase 2) extends the whitelist; the matching emits in `encounters.ts` are also Phase 2.
- Session recap content is a placeholder concatenation of public timeline rows; the AI-generated recap arrives in Phase 2 (route) + Phase 6 (UI).

**Kickoff prompt**
```
Read .cursor/plans/structured_timeline_redesign_6f9ad989.plan.md and execute Phase 1 (Backend foundation). Follow the phase scope and definition of done in section 7. Stop at the phase boundary and report what was migrated, what files changed, and any open issues.
```

---

### Phase 2 — Backend new routes + DM AI

**Depends on**: Phase 1 merged.

**Scope**
- Migrations: `028_character_conditions.sql` and `029_expand_timeline_event_types.sql` (see §1 for schema + whitelist additions).
- Wire character-condition persistence into `worldActions.applyAction`: implement `apply_character_condition` / `remove_character_condition` against the new `character_conditions` table (replaces the Phase 1 "not implemented" stub). Surface helper `getCharacterConditions(characterId)` for the campaignContext + future Phase 5/6 UI.
- Extend [`backend/src/routes/encounters.ts`](backend/src/routes/encounters.ts) emits to cover `turn_advanced`, `opportunity_attack`, `transient_effect_applied`, `transient_effect_removed`, `ac_revealed` (the events unlocked by migration 029). Each hooks into the existing realtime publish points in the encounter routes.
- New routes: [`backend/src/routes/timeline.ts`](backend/src/routes/timeline.ts), [`backend/src/routes/locationDetails.ts`](backend/src/routes/locationDetails.ts) (plus nested detail routes mounted from [`backend/src/routes/locations.ts`](backend/src/routes/locations.ts)), [`backend/src/routes/interactionScenes.ts`](backend/src/routes/interactionScenes.ts), [`backend/src/routes/skillCheckRequests.ts`](backend/src/routes/skillCheckRequests.ts), [`backend/src/routes/dmAdjust.ts`](backend/src/routes/dmAdjust.ts), [`backend/src/routes/party.ts`](backend/src/routes/party.ts), `POST /sessions/:id/recap` added to [`backend/src/routes/sessions.ts`](backend/src/routes/sessions.ts).
- Replace [`backend/src/routes/dmScribe.ts`](backend/src/routes/dmScribe.ts) with `backend/src/routes/dmAi.ts` (ask + narrate + drafts CRUD + apply). _(Note: in Phase 1 `dmScribe.ts` was deleted outright since its backing tables were dropped; Phase 2 simply lands `dmAi.ts` as its replacement.)_
- New service [`backend/src/services/dmNarrationExtract.ts`](backend/src/services/dmNarrationExtract.ts) (streaming extract, system prompt enumerating all ~19 worldActions kinds incl. the per-target condition splits, ref resolution against campaign context).
- Update [`backend/src/services/campaignContext.ts`](backend/src/services/campaignContext.ts): already reads `campaign_timeline_events` after Phase 1; Phase 2 layers in `interaction_scenes` (with final summaries + participant gating) + `npc_dispositions` + `character_conditions` (so DM Ask sees current PC condition state).
- Mount all new routes in [`backend/src/routes/campaigns.ts`](backend/src/routes/campaigns.ts).

**Out of scope**: any frontend changes.

**Definition of done**
- Migrations 028 + 029 apply cleanly on a fresh DB and idempotently on the Phase 1 DB.
- `npm run build` passes in `backend/`.
- `curl` smoke for each new endpoint returns 2xx with valid auth/body (or documented expected error).
- `apply_character_condition` writes a `character_conditions` row + emits `condition_applied`; `remove_character_condition` deletes the row + emits `condition_removed`.
- A combat smoke (start encounter, advance turn, resolve an opportunity attack, toggle AC visibility, apply Bardic Inspiration as a transient effect) produces one timeline row of each new `event_type`.
- DM AI `/ask` returns the same RAG output the old `/dm-scribe/query` did against the same data.
- DM AI `/narrate` endpoint accepts a draft message and persists at least one `dm_draft_proposal` for a known-good narration. If the model emits malformed `<action>...</action>` tags (invalid JSON or missing `kind`/`payload`), the server adds a single **`dm_only` `log_event` proposal** for DM review instead of silently turning the user message into a public `log_event`.
- App dev server starts; existing flows still work.

**Kickoff prompt**
```
Read .cursor/plans/structured_timeline_redesign_6f9ad989.plan.md and execute Phase 2 (Backend new routes + DM AI). Phase 1 is merged. Follow the phase scope and definition of done in section 7. Stop at the phase boundary and report endpoints added, smoke results, and any open issues.
```

---

### Phase 3 — Frontend infrastructure + cleanup

**Depends on**: Phase 2 merged.

**Scope**
- [`frontend/src/lib/api.ts`](frontend/src/lib/api.ts): add namespaces `timeline`, `locationDetails`, `interactionScenes`, `skillCheckRequests`, `dmAdjust`, `party`, `dmAi`. Remove `scribe`, `dmScribe.list/submit/events`. Prefer HTTP paths under `locations/:locationId/details/*` for detail CRUD (see §2); keep `location-details/*` only if you want a thin wrapper or parity tests.
- [`frontend/src/lib/queryClient.ts`](frontend/src/lib/queryClient.ts): new query keys + invalidation rules for the new event types.
- [`frontend/src/lib/appsync.ts`](frontend/src/lib/appsync.ts): dispatch cases for all new AppSync events from §6 step 5.
- [`frontend/src/store/index.ts`](frontend/src/store/index.ts): add `activeSceneId`, `pendingCheckRequestCount`, `dmDraftId`. Remove `scribeKeeperUserId` and related actions.
- Delete: [`frontend/src/components/scribe/ScribePanel.tsx`](frontend/src/components/scribe/ScribePanel.tsx), `DmRecordMode.tsx`, `DmQueryMode.tsx`, `ClarificationDrawer.tsx`. Remove all imports/usages.
- Strip scribe-keeper select from [`frontend/src/components/campaign/StartSessionDialog.tsx`](frontend/src/components/campaign/StartSessionDialog.tsx).
- Tighten [`frontend/src/components/character/CharacterAdvisorPanel.tsx`](frontend/src/components/character/CharacterAdvisorPanel.tsx) system prompt — character mechanics only, no canon/timeline proposals.

**Out of scope**: any new UI components beyond what's needed to keep the app compiling.

**Definition of done**
- `npm run build` passes in `frontend/`.
- App dev server starts and loads campaign list, campaign detail, character sheet without console errors.
- Old scribe panels are gone; no broken imports.

**Kickoff prompt**
```
Read .cursor/plans/structured_timeline_redesign_6f9ad989.plan.md and execute Phase 3 (Frontend infrastructure + cleanup). Phases 1-2 are merged. Follow the phase scope and definition of done in section 7. Stop at the phase boundary.
```

---

### Phase 4 — Timeline view + EntityDrawer rebuild

**Depends on**: Phase 3 merged.

**Scope**
- Rewrite [`frontend/src/app/campaigns/[campaignId]/timeline/page.tsx`](frontend/src/app/campaigns/[campaignId]/timeline/page.tsx) and [`frontend/src/components/timeline/TimelineView.tsx`](frontend/src/components/timeline/TimelineView.tsx).
- New `frontend/src/components/timeline/TimelineEvent.tsx` + `EntityChip.tsx`.
- Extend [`frontend/src/components/timeline/EntityDrawer.tsx`](frontend/src/components/timeline/EntityDrawer.tsx) for: location_detail, spell, item, combatant, encounter, interaction_scene, character (NPC/Location/Quest/Faction already supported). Stacked drawer behavior.
- DM-only per-entry visibility toggle + edit-summary + delete (calls `PATCH/DELETE /v1/campaigns/:campaignId/timeline/:eventId` — implemented in Phase 2 [`backend/src/routes/timeline.ts`](backend/src/routes/timeline.ts)).
- Category chip filters, entity filter pill, session collapsibles, scene collapsibles.

**Out of scope**: gameplay screen, DM AI panel, combat log drawer.

**Definition of done**
- Timeline page renders all 30+ event types from `event_type` enum without crashes (use seeded events from manual API calls or DM AI Narrate from Phase 2).
- Entity chips open drawers; stacked drawers work.
- DM can hide / edit / delete a row; players see the change in real time.

**Kickoff prompt**
```
Read .cursor/plans/structured_timeline_redesign_6f9ad989.plan.md and execute Phase 4 (Timeline view + EntityDrawer). Phases 1-3 are merged. Follow the phase scope and definition of done in section 7. Stop at the phase boundary.
```

---

### Phase 5 — DM gameplay screen + DM AI panel

**Depends on**: Phase 4 merged.

**Scope**
- Rewrite DM portion of [`frontend/src/app/campaigns/[campaignId]/gameplay/page.tsx`](frontend/src/app/campaigns/[campaignId]/gameplay/page.tsx).
- New components in `frontend/src/components/campaign/`: `LocationCard.tsx`, `LocationDetailsPanel.tsx`, `RunCheckDialog.tsx`, `CompileRevealView.tsx`, `ScenesPanel.tsx`, `StartSceneDialog.tsx`, `EndSceneDialog.tsx`, `DmAdjustPanel.tsx`, `PendingCheckRequestsCard.tsx`.
- New `frontend/src/components/assistant/DmAiPanel.tsx` (Ask / Narrate toggle, chat, Draft Changes panel, Apply All, per-card edit/dismiss/reorder, unresolved-ref resolver).
- Update [`frontend/src/components/campaign/TopModeBanner.tsx`](frontend/src/components/campaign/TopModeBanner.tsx): location pill (tap to change), scene pill (participants + DM only).
- Wire all to the routes from Phase 2.

**Out of scope**: player view of gameplay, combat log drawer, item-use UI, session recap UI, inspiration on player CharacterSheet/DicePromptSheet.

**Definition of done**
- DM can run a full adventuring session end-to-end: set a location, author a detail, start a scene, narrate via AI (proposals appear, edit one, apply all), run a skill check, compile reveal, adjust HP/loot, end the scene.
- All actions land as timeline events visible in the Timeline view from Phase 4.

**Kickoff prompt**
```
Read .cursor/plans/structured_timeline_redesign_6f9ad989.plan.md and execute Phase 5 (DM gameplay screen + DM AI panel). Phases 1-4 are merged. Follow the phase scope and definition of done in section 7. Stop at the phase boundary.
```

---

### Phase 6 — Player gameplay + combat log + polish

**Depends on**: Phase 5 merged.

**Scope**
- Player view of [`frontend/src/app/campaigns/[campaignId]/gameplay/page.tsx`](frontend/src/app/campaigns/[campaignId]/gameplay/page.tsx): location summary + visible details + Request Check button per detail + pending request status + quest-hook banner.
- New `frontend/src/components/combat/CombatLogDrawer.tsx` mounted in [`frontend/src/components/combat/CombatView.tsx`](frontend/src/components/combat/CombatView.tsx).
- Combat + scene coexistence: scene collapsible panel inside combat view + "Switch to Narrate" shortcut.
- Item use: backend `POST /characters/:id/items/:itemId/use` (add to [`backend/src/routes/characterPersonal.ts`](backend/src/routes/characterPersonal.ts) if not done in Phase 1) + "Use" button in [`frontend/src/components/inventory/PersonalInventory.tsx`](frontend/src/components/inventory/PersonalInventory.tsx) auto-applying via `worldActions.applyAction`.
- Inspiration on player UI: star on [`frontend/src/components/character/CharacterSheet.tsx`](frontend/src/components/character/CharacterSheet.tsx) header; "Spend for advantage" toggle on [`frontend/src/components/combat/DicePromptSheet.tsx`](frontend/src/components/combat/DicePromptSheet.tsx).
- Conditions on player UI: render `character_conditions` chips on the CharacterSheet (out-of-combat) and reconcile against `combatant_conditions` chips on `CombatantCard` during combat (no UI dedupe required — they're separate stores by design; see migration 028 notes in §1).
- Session recap UI: "Generate recap with AI" button on session-end flow ([`frontend/src/components/campaign/StartSessionDialog.tsx`](frontend/src/components/campaign/StartSessionDialog.tsx) or new dialog) + editable draft -> save to `sessions.summary`.
- Final cleanup pass: remove any leftover dead scribe code, dead types, unused query keys.

**Definition of done**
- Player can play a full session: see location + details, request a check, watch reveal land in their card + timeline + quest hook banner if applicable, fight in combat with live log drawer, use a healing potion (HP increases, event in timeline), spend inspiration on a roll for advantage.
- DM can end the session and generate an AI recap, edit it, save it.
- Build passes; no console errors; no leftover scribe references in the repo (`rg scribe` returns only docs/PRD).

**Kickoff prompt**
```
Read .cursor/plans/structured_timeline_redesign_6f9ad989.plan.md and execute Phase 6 (Player gameplay + combat log + polish). Phases 1-5 are merged. Follow the phase scope and definition of done in section 7. This is the final phase. Stop at the phase boundary.
```

---

### Phase dependency graph

```mermaid
flowchart LR
    P1[Phase 1<br/>Backend foundation] --> P2[Phase 2<br/>Backend routes + DM AI]
    P2 --> P3[Phase 3<br/>Frontend infra + cleanup]
    P3 --> P4[Phase 4<br/>Timeline + EntityDrawer]
    P4 --> P5[Phase 5<br/>DM gameplay + DM AI panel]
    P5 --> P6[Phase 6<br/>Player gameplay + combat + polish]
```

Strictly sequential: each phase consumes interfaces shipped by the previous. If you find missing scope mid-phase, add it to the current phase rather than skipping ahead — keeps the dependency line clean.
