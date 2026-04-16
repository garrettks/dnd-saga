# REST API Reference

AWS API Gateway + Lambda backend. All endpoints are under the base path `/v1`.

**Authentication:** Every endpoint requires `Authorization: Bearer <Cognito JWT>` unless marked public. The caller's identity is resolved from the JWT on every request — no separate session cookie.

**Roles:** `DM` = the single Dungeon Master of a given campaign. `Player` = any non-DM campaign member. `Owner` = the authenticated user who owns the resource (e.g., their own character). `Any member` = DM or any player in the campaign.

**Conventions:**
- `campaignId`, `sessionId`, etc. are UUIDs.
- `PATCH` uses partial updates (only supplied fields are changed).
- `403` is returned when a role check fails. `404` is returned when a resource doesn't exist or the caller lacks visibility (to avoid leaking existence of DM-only data).

---

## Auth

Cognito handles registration, login, OAuth (Google/Apple), password reset, and token issuance directly. The app backend has two thin hooks:

### `POST /auth/profile`
Post-confirmation trigger — called once after a new Cognito user is confirmed. Creates the `users` record in the app database.

| Field | Notes |
|---|---|
| **Request** | Triggered by Cognito Lambda trigger; body contains Cognito `sub`, `email`, `name` |
| **Response** | `{ userId, email, displayName }` |
| **Auth** | Cognito trigger (internal) |

### `GET /auth/me`
Returns the current user's profile.

| Field | Notes |
|---|---|
| **Response** | `{ userId, email, displayName, avatarUrl, createdAt }` |
| **Auth** | Authenticated |

---

## Campaigns

### `GET /campaigns`
List all campaigns the current user is a member of.

| Field | Notes |
|---|---|
| **Response** | Array of `{ campaignId, name, description, role, currentMode, memberCount, createdAt }` |
| **Auth** | Authenticated |

### `POST /campaigns`
Create a new campaign. The creator is assigned the DM role automatically.

| Field | Notes |
|---|---|
| **Request** | `{ name: string, description?: string }` |
| **Response** | `{ campaignId, name, description, inviteCode, currentMode: "exploration" }` |
| **Auth** | Authenticated |

### `GET /campaigns/:campaignId`
Get campaign details including current mode and active encounter (if any).

| Field | Notes |
|---|---|
| **Response** | `{ campaignId, name, description, currentMode, activeEncounterId?, activeSessionId?, inviteCode, members: [...], createdAt }` |
| **Auth** | Any member |

### `PATCH /campaigns/:campaignId`
Update campaign name or description.

| Field | Notes |
|---|---|
| **Request** | `{ name?: string, description?: string }` |
| **Response** | Updated campaign object |
| **Auth** | DM only |

### `DELETE /campaigns/:campaignId`
Permanently delete the campaign and all associated data.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `POST /campaigns/:campaignId/invite/regenerate`
Revoke the current invite code and issue a new one.

| Field | Notes |
|---|---|
| **Response** | `{ inviteCode: string }` |
| **Auth** | DM only |

### `DELETE /campaigns/:campaignId/invite`
Revoke the invite code without issuing a replacement. New joins are blocked until regenerated.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `POST /campaigns/:campaignId/mode`
Transition the campaign to a new mode. Entering `combat` requires an active session. Entering `rest` requires specifying rest type.

| Field | Notes |
|---|---|
| **Request** | `{ mode: "exploration" \| "combat" \| "rest", restType?: "short" \| "long" }` |
| **Response** | `{ campaignId, currentMode, activeEncounterId? }` |
| **Auth** | DM only |
| **Side effects** | Publishes `campaign.mode_changed` AppSync event to all members |

---

## Campaign Members

### `GET /campaigns/:campaignId/members`
List all members with roles and linked characters.

| Field | Notes |
|---|---|
| **Response** | Array of `{ userId, displayName, role, characterId?, characterName?, joinedAt }` |
| **Auth** | Any member |

### `POST /campaigns/join`
Join a campaign via invite code. Player must also link a character (see Characters — this step can follow).

| Field | Notes |
| --- | --- |
| **Request** | `{ inviteCode: string }` |
| **Response** | `{ campaignId, name, role: "player" }` |
| **Auth** | Authenticated; fails if invite code is revoked or expired |

**Invite link deep linking:** Invite links follow the URL pattern `[app-domain]/join/{code}`. If a user opens the link while unauthenticated, they are redirected to the auth flow with the full join URL as a `returnTo` parameter; after sign-in or sign-up, the app resumes the join flow automatically. The PWA web app manifest registers the `/join/*` path so the app intercepts these links when installed on mobile.

### `PATCH /campaigns/:campaignId/members/:userId/scribe-keeper`

Designate or remove the Scribe Keeper role for a campaign member. Only one Scribe Keeper may exist at a time — assigning a new one removes the previous designation.

| Field | Notes |
| --- | --- |
| **Request** | `{ isScribeKeeper: boolean }` |
| **Auth** | DM only |
| **Side effects** | Previous Scribe Keeper loses Campaign Scribe submit access immediately |

### `DELETE /campaigns/:campaignId/members/:userId`
Remove a member from the campaign. A player may call this to remove themselves (leave). DM may call this to remove any player.

| Field | Notes |
|---|---|
| **Auth** | DM (to remove others), or Owner (to leave) |
| **Note** | DM cannot remove themselves — use role transfer first |

### `PATCH /campaigns/:campaignId/members/:userId/role`
Transfer the DM role to another member. Caller loses DM role and becomes a player.

| Field | Notes |
|---|---|
| **Request** | `{ role: "dm" }` |
| **Auth** | DM only; target must be an existing campaign member |

---

## Characters

### `GET /campaigns/:campaignId/characters`
List all characters in the campaign.

| Field | Notes |
|---|---|
| **Response** | Array of character summary objects `{ characterId, name, class, level, hpCurrent, hpMax, ownerId }` |
| **Auth** | Any member. Enemy HP redacted for players (DM sees all). |

### `POST /campaigns/:campaignId/characters`
Create a new character linked to the campaign. Can be manual entry or seeded by DDB sync (see sync endpoint).

| Field | Notes |
|---|---|
| **Request** | `{ name, ddbCharacterId?, class, subclass?, level, ... }` |
| **Response** | Full character object |
| **Auth** | Any member (creates their own character); DM may create NPC/enemy characters |

### `GET /campaigns/:campaignId/characters/:characterId`
Get full character sheet including spells, inventory, resources, and currency.

| Field | Notes |
|---|---|
| **Response** | `{ characterId, name, class, subclass, level, race, background, abilityScores, hp, ac, speed, initiativeModifier, proficiencyBonus, savingThrows, skills, spells, spellSlots, resources, inventory, currency, features, lastSyncedAt, ... }` |
| **Auth** | Any member may read. Players only see their own character's full detail; other players see a summary view. DM sees all. |

### `PATCH /campaigns/:campaignId/characters/:characterId`
Manually update character fields (e.g., manual HP correction in Exploration mode).

| Field | Notes |
|---|---|
| **Request** | Any subset of character fields |
| **Auth** | Owner or DM |

### `DELETE /campaigns/:campaignId/characters/:characterId`
Remove a character from the campaign.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `PATCH /campaigns/:campaignId/characters/:characterId/resources`
Update a character's session-scoped resource state: current spell slot availability and class feature charge counts. Base maximums come from the character sheet and are never modified here. On long rest, the server resets all resources to maximums automatically — clients do not call this endpoint for that.

| Field | Notes |
|---|---|
| **Request** | `{ spellSlots?: { "1": number, "2": number, ... }, features?: [{ featureName: string, usesRemaining: number }] }` |
| **Response** | `{ characterId, spellSlots, features, updatedAt }` |
| **Auth** | Owner or DM |
| **Side effects** | Publishes `character.resources_updated` AppSync event to all members |

### `POST /campaigns/:campaignId/characters/:characterId/sync`
Trigger a D&D Beyond sync for the character. Fetches from the DDB character JSON endpoint, overwrites all local data (FR-04: DDB always wins), updates `lastSyncedAt`.

| Field | Notes |
|---|---|
| **Response** | Updated full character object + `{ lastSyncedAt, validationWarnings?: string[] }` |
| **Auth** | Owner only |
| **Error** | `502` if DDB fetch fails; existing local data preserved |

---

## Sessions

### `GET /campaigns/:campaignId/sessions`
List all sessions for the campaign, most recent first.

| Field | Notes |
|---|---|
| **Response** | Array of `{ sessionId, startedAt, endedAt?, status, summaryAvailable }` |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/sessions`
Start a new session. Only one active session may exist at a time.

| Field | Notes |
|---|---|
| **Request** | `{ name?: string }` |
| **Response** | `{ sessionId, campaignId, startedAt, status: "active" }` |
| **Auth** | Any member (FR-10) |

### `GET /campaigns/:campaignId/sessions/:sessionId`
Get session details including associated encounter IDs.

| Field | Notes |
|---|---|
| **Response** | `{ sessionId, name, startedAt, endedAt?, status, encounterIds, summary? }` |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/sessions/:sessionId/end`
End the active session. Triggers AI summary generation asynchronously.

| Field | Notes |
|---|---|
| **Response** | `{ sessionId, endedAt, status: "ended", summaryPending: true }` |
| **Auth** | Any member (FR-10) |
| **Side effects** | Publishes `session.ended` AppSync event; AI summary delivered via `session.summary_ready` event when complete |

### `GET /campaigns/:campaignId/sessions/:sessionId/summary`
Retrieve the AI-generated session summary paragraph.

| Field | Notes |
|---|---|
| **Response** | `{ sessionId, summary: string, generatedAt }` |
| **Auth** | Any member |
| **Note** | Returns `404` until summary generation is complete |

### `GET /campaigns/:campaignId/sessions/:sessionId/events`
List all parsed session events in chronological order. Powers the session timeline view. Events are created by the AI Scribe Lambda as it processes scribe entries.

| Field | Notes |
|---|---|
| **Response** | Array of `{ eventId, eventType, eventData, scribeEntryId?, createdAt }` |
| **Event types** | `inventory_change`, `currency_change`, `npc_introduced`, `npc_updated`, `location_updated`, `quest_updated`, `faction_standing_changed`, `story_event`, `combat_stat` |
| **Auth** | Any member |

---

## Scribe Entries

### `POST /campaigns/:campaignId/sessions/:sessionId/scribe`
Submit a Campaign Scribe entry. The AI parses and routes the content asynchronously.

| Field | Notes |
|---|---|
| **Request** | `{ text: string }` |
| **Response** | `{ entryId, status: "processing" }` |
| **Auth** | Scribe Keeper or DM only (see FR-06) |
| **Side effects** | Fires `scribe.processing` to submitter and DM immediately; AI result delivered via `scribe.entry_processed` to all members; ambiguous entries trigger `scribe.ambiguity_question` to submitter and `scribe.pending_review` to DM |

### `GET /campaigns/:campaignId/sessions/:sessionId/scribe`
List all scribe entries for a session, including parse status.

| Field | Notes |
|---|---|
| **Response** | Array of `{ entryId, text, status, parsedEvents?, submittedBy, submittedAt }` |
| **Auth** | Any member |

### `GET /campaigns/:campaignId/scribe/pending`
List all scribe entries currently awaiting ambiguity resolution, across all sessions.

| Field | Notes |
|---|---|
| **Response** | Array of `{ entryId, text, clarificationQuestion, sessionId, submittedBy, submittedAt }` |
| **Auth** | DM only |

### `POST /campaigns/:campaignId/scribe/:entryId/resolve`
Submit a clarification answer (or explicitly skip) for an ambiguous scribe entry.

| Field | Notes |
|---|---|
| **Request** | `{ action: "answer" \| "skip", response?: string }` |
| **Response** | `{ entryId, status: "processing" \| "skipped" }` |
| **Auth** | Any member (typically the original submitter or DM) |

### `GET /campaigns/:campaignId/scribe/mine`
List the current user's own scribe entries across all sessions in this campaign, ordered by submission time descending. Allows players to review their submission history and respond to any missed ambiguity prompts they did not catch via AppSync.

| Field | Notes |
|---|---|
| **Response** | Array of `{ entryId, text, status, clarificationQuestion?, sessionId, submittedAt }` |
| **Auth** | Any member (returns only the caller's own entries) |

### `POST /campaigns/:campaignId/scribe/:entryId/confirm-destructive`

Confirm or deny a pending destructive operation requested by the AI Scribe (FR-63).

| Field | Notes |
|---|---|
| **Request** | `{ confirmed: boolean }` |
| **Auth** | Original submitter or DM |
| **Side effects** | On confirm: destructive operation executes and result fires via `scribe.entry_processed`. On deny: entry resolves with no data change. |

---

## DM Scribe

Private scribe for the DM only. Entries are never visible to campaign members. See FR-74 and FR-77.

### `POST /campaigns/:campaignId/dm-scribe`
Submit a DM Scribe entry. The AI routes to DM-only data stores asynchronously.

| Field | Notes |
|---|---|
| **Request** | `{ text: string }` |
| **Response** | `{ entryId, status: "processing" }` |
| **Auth** | DM only |
| **Side effects** | Fires `scribe.processing` to DM only; result delivered via `scribe.dm_entry_processed` on the DM's private channel |

### `GET /campaigns/:campaignId/dm-scribe`
List the DM's scribe entries for this campaign across all sessions.

| Field | Notes |
|---|---|
| **Response** | Array of `{ entryId, text, status, parsedEvents?, submittedAt }` |
| **Auth** | DM only |

### `GET /campaigns/:campaignId/dm-scribe/events`

List all DM-only timeline events created by the DM Scribe.

| Field | Notes |
|---|---|
| **Response** | Array of `{ eventId, eventType, eventData, scribeEntryId?, createdAt }` |
| **Auth** | DM only |

---

## NPCs

### `GET /campaigns/:campaignId/npcs`
List all NPCs in the campaign.

| Field | Notes |
|---|---|
| **Response** | Array of `{ npcId, name, status, factionId?, locationId?, dmNotesAvailable }` |
| **Auth** | Any member. `dmNotes` field only populated for DM. |

### `POST /campaigns/:campaignId/npcs`
Create a new NPC.

| Field | Notes |
|---|---|
| **Request** | `{ name, description?, status?, factionId?, locationId?, notes?, dmNotes? }` |
| **Auth** | DM only (Scribe can also trigger this internally) |

### `GET /campaigns/:campaignId/npcs/:npcId`
Get NPC details.

| Field | Notes |
|---|---|
| **Response** | `{ npcId, name, description, status, factionId?, locationId?, notes, dmNotes? }` |
| **Auth** | Any member. `dmNotes` visible to DM only. |

### `PATCH /campaigns/:campaignId/npcs/:npcId`
Update NPC fields.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `DELETE /campaigns/:campaignId/npcs/:npcId`
Delete an NPC.

| Field | Notes |
|---|---|
| **Auth** | DM only |

---

## Locations

### `GET /campaigns/:campaignId/locations`
List all locations in the campaign.

| Field | Notes |
|---|---|
| **Response** | Array of `{ locationId, name, parentLocationId?, isCurrentPartyLocation, dmNotesAvailable }` |
| **Auth** | Any member. `dmNotes` field only populated for DM. |

### `POST /campaigns/:campaignId/locations`
Create a new location.

| Field | Notes |
|---|---|
| **Request** | `{ name, description?, parentLocationId?, notes?, dmNotes?, isCurrentPartyLocation?: boolean }` |
| **Auth** | DM only (Scribe can also trigger this internally) |

### `GET /campaigns/:campaignId/locations/:locationId`
Get location details.

| Field | Notes |
|---|---|
| **Response** | `{ locationId, name, description, parentLocationId?, isCurrentPartyLocation, notes, dmNotes? }` |
| **Auth** | Any member. `dmNotes` visible to DM only. |

### `PATCH /campaigns/:campaignId/locations/:locationId`
Update location fields.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `DELETE /campaigns/:campaignId/locations/:locationId`
Delete a location.

| Field | Notes |
|---|---|
| **Auth** | DM only |

---

## Quests

### `GET /campaigns/:campaignId/quests`
List all quests in the campaign.

| Field | Notes |
|---|---|
| **Response** | Array of `{ questId, title, status, objectiveCount, completedObjectiveCount }` |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/quests`
Create a new quest.

| Field | Notes |
|---|---|
| **Request** | `{ title, description?, status?: "active" \| "completed" \| "failed" \| "abandoned", giverNpcId? }` |
| **Auth** | DM only (Scribe can also trigger this internally) |

### `GET /campaigns/:campaignId/quests/:questId`
Get quest details with all objectives.

| Field | Notes |
|---|---|
| **Response** | `{ questId, title, description, status, giverNpcId?, objectives: [{ objectiveId, description, status, order }] }` |
| **Auth** | Any member |

### `PATCH /campaigns/:campaignId/quests/:questId`
Update quest fields (e.g., mark complete, change description).

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `DELETE /campaigns/:campaignId/quests/:questId`
Delete a quest and its objectives.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `POST /campaigns/:campaignId/quests/:questId/objectives`
Add an objective to a quest.

| Field | Notes |
|---|---|
| **Request** | `{ description, status?: "pending" \| "completed" \| "failed", order?: number }` |
| **Auth** | DM only |

### `PATCH /campaigns/:campaignId/quests/:questId/objectives/:objectiveId`
Update an objective (e.g., mark it complete).

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `DELETE /campaigns/:campaignId/quests/:questId/objectives/:objectiveId`
Remove an objective.

| Field | Notes |
|---|---|
| **Auth** | DM only |

---

## Factions

### `GET /campaigns/:campaignId/factions`
List all factions with current party standing.

| Field | Notes |
|---|---|
| **Response** | Array of `{ factionId, name, standingValue, standingLabel }` |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/factions`
Create a new faction.

| Field | Notes |
|---|---|
| **Request** | `{ name, description?, standingValue?: number, standingLabel?: string }` |
| **Auth** | DM only |

### `GET /campaigns/:campaignId/factions/:factionId`
Get faction details and standing history.

| Field | Notes |
|---|---|
| **Response** | `{ factionId, name, description, standingValue, standingLabel, updatedAt }` |
| **Auth** | Any member |

### `PATCH /campaigns/:campaignId/factions/:factionId`
Update faction name or description.

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `PATCH /campaigns/:campaignId/factions/:factionId/standing`
Update the party's standing with this faction.

| Field | Notes |
|---|---|
| **Request** | `{ standingValue: number, standingLabel?: string }` |
| **Auth** | DM only (Scribe can also trigger this internally) |

### `DELETE /campaigns/:campaignId/factions/:factionId`
Delete a faction.

| Field | Notes |
|---|---|
| **Auth** | DM only |

---

## Party Inventory & Currency

The party inventory and currency are campaign-scoped shared stores, distinct from individual character inventories. The AI Scribe writes to both; DM can also edit manually. All members can read.

### `GET /campaigns/:campaignId/inventory`
List all items in the party's shared inventory.

| Field | Notes |
|---|---|
| **Response** | Array of `{ itemId, name, quantity, description?, slug?, source: "manual" \| "scribe", addedAt }` |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/inventory`
Add an item to the party inventory.

| Field | Notes |
|---|---|
| **Request** | `{ name: string, quantity?: number, description?: string, slug?: string, source: "manual" \| "scribe" }` |
| **Response** | `{ itemId, name, quantity, description?, slug? }` |
| **Auth** | DM only (Scribe can also trigger this internally) |
| **Side effects** | Publishes `world.inventory_updated` AppSync event |

### `PATCH /campaigns/:campaignId/inventory/:itemId`
Update an inventory item's quantity, name, or description.

| Field | Notes |
|---|---|
| **Request** | `{ quantity?: number, name?: string, description?: string }` |
| **Auth** | DM only |
| **Side effects** | Publishes `world.inventory_updated` |

### `DELETE /campaigns/:campaignId/inventory/:itemId`
Remove an item from the party inventory.

| Field | Notes |
|---|---|
| **Auth** | DM only |
| **Side effects** | Publishes `world.inventory_updated` with `changeType: "removed"` |

### `GET /campaigns/:campaignId/currency`
Get the party's current currency across all standard denominations.

| Field | Notes |
|---|---|
| **Response** | `{ cp, sp, ep, gp, pp }` (copper, silver, electrum, gold, platinum) |
| **Auth** | Any member |

### `PATCH /campaigns/:campaignId/currency`
Update the party currency. Accepts absolute values, not deltas — the client sends the new totals.

| Field | Notes |
|---|---|
| **Request** | `{ cp?: number, sp?: number, ep?: number, gp?: number, pp?: number }` |
| **Auth** | DM only (Scribe can also trigger this internally) |
| **Side effects** | Publishes `world.currency_updated` AppSync event |

---

## Combat / Encounters

All encounter endpoints are only accessible while the campaign has an active session.

### `POST /campaigns/:campaignId/encounters`
Start a new combat encounter. Campaign mode transitions to `combat` implicitly.

| Field | Notes |
|---|---|
| **Request** | `{ name?: string, sessionId: string }` |
| **Response** | `{ encounterId, name, status: "active", round: 1, sessionId }` |
| **Auth** | DM only |
| **Side effects** | Publishes `encounter.started` AppSync event |

### `GET /campaigns/:campaignId/encounters`
List all encounters for the campaign (archived and active).

| Field | Notes |
|---|---|
| **Response** | Array of `{ encounterId, name, sessionId, status, round, startedAt, endedAt? }` |
| **Auth** | DM only for archived encounters; any member for the active encounter |

### `GET /campaigns/:campaignId/encounters/:encounterId`
Get full encounter state: combatants, turn order, round, conditions.

| Field | Notes |
|---|---|
| **Response** | `{ encounterId, name, status, round, currentTurnCombatantId, combatants: [...], startedAt }` |
| **Note** | Enemy HP is included in the response only for the DM. Players receive `null` for enemy HP fields. |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/encounters/:encounterId/end`
End the encounter. Triggers encounter summary generation.

| Field | Notes |
|---|---|
| **Response** | `{ encounterId, status: "ended", endedAt }` |
| **Auth** | DM only |
| **Side effects** | Publishes `encounter.ended`; triggers stat rollup; drops all active concentration |

### `POST /campaigns/:campaignId/encounters/:encounterId/combatants`
Add a combatant to the encounter. Players add themselves; DM adds enemies.

| Field | Notes |
|---|---|
| **Request** | `{ type: "player_character" \| "enemy" \| "npc", characterId?: string, name?: string, hpMax?: number, initiativeModifier?: number }` |
| **Response** | `{ combatantId, name, type, hpCurrent, hpMax, initiative: null, turnOrder: null }` |
| **Auth** | Player (own character only), DM (any) |

### `DELETE /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId`
Remove a combatant from the encounter (e.g., they flee, or were added in error).

| Field | Notes |
|---|---|
| **Auth** | DM only |

### `PATCH /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/initiative`
Set or update a combatant's initiative roll total.

| Field | Notes |
|---|---|
| **Request** | `{ initiative: number }` |
| **Auth** | Player (own character), DM (any) |
| **Side effects** | Publishes `encounter.initiative_set`; server re-sorts turn order and publishes updated order |

### `PATCH /campaigns/:campaignId/encounters/:encounterId/turn-order`
Manually reorder combatants in the initiative list (e.g., to break ties by DM drag).

| Field | Notes |
|---|---|
| **Request** | `{ order: [combatantId, ...] }` — full ordered array |
| **Auth** | DM only |
| **Side effects** | Publishes `encounter.turn_order_updated` |

### `POST /campaigns/:campaignId/encounters/:encounterId/turn/next`
Advance to the next combatant's turn. Increments round counter when the last combatant's turn ends.

| Field | Notes |
|---|---|
| **Response** | `{ round, currentTurnCombatantId, turnIndex }` |
| **Auth** | DM, or the player whose turn it currently is |
| **Side effects** | Publishes `encounter.turn_advanced`; decrements condition durations and removes expired conditions; triggers concentration drop for unconscious combatants |

### `PATCH /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/hp`
Update a combatant's HP (damage, healing, or temp HP).

| Field | Notes |
|---|---|
| **Request** | `{ hpCurrent?: number, hpTemp?: number, hpMax?: number }` |
| **Note** | Server enforces: temp HP depleted before regular HP; `hpCurrent` floored at 0. |
| **Auth** | Player (own character), DM (any). Players cannot see or update enemy HP. |
| **Side effects** | Publishes `combatant.hp_updated`; if `hpCurrent` reaches 0, triggers death save mode and publishes `combatant.death_save_started`; if concentrating, publishes `combatant.concentration_check_required` |

### `POST /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/death-save`
Record the result of a death saving throw.

| Field | Notes |
|---|---|
| **Request** | `{ roll: number }` — the raw d20 result (server applies 2024 rules: 1 = 2 failures, 20 = stabilized at 1 HP) |
| **Response** | `{ successes, failures, isStable, isDead, hpCurrent }` |
| **Auth** | Player (own character), DM (any) |
| **Side effects** | Publishes `combatant.death_save_recorded`; if 3 failures or `isDead`, publishes DM alert |

### `POST /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/conditions`
Apply a condition to a combatant.

| Field | Notes |
|---|---|
| **Request** | `{ condition: string, durationRounds?: number }` |
| **Auth** | DM, or Scribe internal call |
| **Side effects** | Publishes `combatant.condition_applied`; publishes player alert |

### `DELETE /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/conditions/:conditionName`
Remove a condition from a combatant.

| Field | Notes |
|---|---|
| **Auth** | DM only |
| **Side effects** | Publishes `combatant.condition_removed` |

### `POST /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration`
Set the active concentration spell for a combatant.

| Field | Notes |
|---|---|
| **Request** | `{ spellName: string }` |
| **Auth** | Player (own character), DM (any) |
| **Side effects** | Publishes `combatant.concentration_changed` |

### `DELETE /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration`
Drop concentration (manual or automated on unconscious/encounter end).

| Field | Notes |
|---|---|
| **Auth** | Player (own character), DM (any), or system |
| **Side effects** | Publishes `combatant.concentration_changed` |

### `POST /campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/concentration-save`
Submit the result of a concentration saving throw after taking damage. The server applies the character's CON save modifier and evaluates against the DC (10 or half the damage taken, whichever is higher). If the save fails, the server drops concentration internally.

| Field | Notes |
|---|---|
| **Request** | `{ roll: number }` — raw d20 face value; server adds CON save modifier |
| **Response** | `{ saved: boolean, dc: number, totalWithModifier: number, spellName?, concentrationDropped: boolean }` |
| **Auth** | Player (own character), DM (any) |
| **Side effects** | If failed: drops concentration server-side, publishes `combatant.concentration_changed` with `isActive: false`. Closes the pending concentration check regardless of outcome. |

---

## Combat Stats

### `POST /campaigns/:campaignId/encounters/:encounterId/events`
Record a combat event (damage dealt, damage taken, healing, kill/KO). Accepts manual DM entry, player self-reports, and Scribe-piped entries.

| Field | Notes |
|---|---|
| **Request** | `{ type: "damage_dealt" \| "damage_taken" \| "healing" \| "kill", sourceCombatantId?: string, targetCombatantId?: string, value: number, damageType?: string, source: "manual" \| "scribe" \| "player_self_report" }` |
| **Auth** | DM (any); Player (own character as `sourceCombatantId` only, `source` must be `"player_self_report"`) |

### `GET /campaigns/:campaignId/encounters/:encounterId/stats`
Get the stat breakdown for one encounter (live or finalized). Includes MVP, most damage taken, healing totals.

| Field | Notes |
|---|---|
| **Response (DM)** | `{ encounterId, perCombatant: [...], totals: {...}, mvp?, punchingBag?, topHealer?, totalKills, isShared }` |
| **Response (Player, when `isShared: true`)** | Same shape but enemy combatant entries are redacted (name only, no HP or individual damage breakdown) |
| **Auth** | DM (always); Player (only when `isShared: true`, otherwise `403`) |

### `PATCH /campaigns/:campaignId/encounters/:encounterId/stats/share`
Toggle whether the encounter summary is visible to players.

| Field | Notes |
|---|---|
| **Request** | `{ isShared: boolean }` |
| **Auth** | DM only |

### `GET /campaigns/:campaignId/sessions/:sessionId/stats`
Session-level rollup: aggregate stats across all encounters in the session.

| Field | Notes |
|---|---|
| **Response** | `{ sessionId, encounterCount, perCharacter: [...], totals: {...} }` |
| **Auth** | DM only |

### `GET /campaigns/:campaignId/stats`
Campaign-level cumulative rollup. Powers the charts view.

| Field | Notes |
|---|---|
| **Response** | `{ campaignId, sessionCount, encounterCount, perCharacter: [...], totals: {...}, chartData: [...] }` |
| **Auth** | DM only |

---

## Rest

Rest endpoints are only accessible while the campaign mode is `rest`. Short rest is a player-interactive flow; long rest has no player API calls — the server resolves everything on mode exit.

### `GET /campaigns/:campaignId/rest/active`
Get the current active rest state including per-character hit dice progress. Returns `404` when no rest is active.

| Field | Notes |
|---|---|
| **Response** | `{ restType: "short" \| "long", status: "active" \| "completed", startedAt, playerProgress: [{ userId, characterId, isReady, hitDiceSpent, hpRecovered }] }` |
| **Auth** | Any member |

### `POST /campaigns/:campaignId/rest/hit-dice`
Record a single hit die spend during an active short rest. May be called multiple times — once per die the player chooses to spend. The server adds the character's CON modifier to the roll result and enforces the HP maximum.

| Field | Notes |
|---|---|
| **Request** | `{ characterId: string, diceType: string, rollResult: number }` — `rollResult` is the raw die face value (e.g., 6 on a d8); CON modifier applied server-side |
| **Response** | `{ hpRecovered: number, hpCurrent: number, hpMax: number, hitDiceRemaining: number }` |
| **Auth** | Owner (their own character), DM (any) |
| **Side effects** | Publishes `rest.hit_dice_spent`; updates character HP in-place |

### `POST /campaigns/:campaignId/rest/ready`
Signal that a player is done spending hit dice and is ready to continue. Once all campaign members have called this, the DM receives an `all_players_ready` alert and may end the rest.

| Field | Notes |
|---|---|
| **Response** | `{ userId, isReady: true, allPlayersReady: boolean }` |
| **Auth** | Any member |
| **Side effects** | Publishes `rest.player_ready` to all members; if `allPlayersReady`, publishes `alert.new` of type `all_players_ready` to DM |

---

## Dice Prompts

### `POST /campaigns/:campaignId/dice-prompts`

DM triggers a manual dice prompt to a specific player (ability checks and saving throws per FR-47). The DM selects the target player, roll type, and ability from the dedicated "Request Roll" panel in the DM View.

| Field | Notes |
| --- | --- |
| **Request** | `{ targetUserId: string, dieType: "d20", purpose: string, modifierType: "ability_check" \| "saving_throw", ability: "str" \| "dex" \| "con" \| "int" \| "wis" \| "cha" }` |
| **Response** | `{ promptId }` |
| **Auth** | DM only |
| **Side effects** | Fires ephemeral `dice.prompt` event to the target player's private channel with the pre-calculated modifier from their character sheet. No result is submitted back via API — the DM adjudicates the outcome. |

---

## Alerts

### `GET /campaigns/:campaignId/alerts`
List all undismissed alerts for the current user in this campaign.

| Field | Notes |
|---|---|
| **Response** | Array of `{ alertId, type, title, message, navigateTo?, createdAt }` |
| **Auth** | Any member (each user sees only their own alerts) |

### `PATCH /campaigns/:campaignId/alerts/:alertId/dismiss`
Dismiss a single alert.

| Field | Notes |
|---|---|
| **Auth** | Owner of the alert |

### `POST /campaigns/:campaignId/alerts/dismiss-all`
Dismiss all of the current user's alerts in this campaign.

| Field | Notes |
|---|---|
| **Auth** | Any member |

---

## Rules

Rules data is sourced from the 2024 SRD (dnd5eapi.co `/api/2024`) with a locally bundled fallback. These endpoints are served from a Lambda that proxies and caches the upstream data; they are not backed by the app's own database tables. Cache TTL should be long (days), as SRD data changes rarely.

All rules endpoints are read-only and authenticated (to prevent unauthenticated abuse of the AI assistant endpoint).

### `GET /rules/search?q=:query`
Full-text search across all rules categories (spells, classes, conditions, equipment, feats, etc.).

| Field | Notes |
|---|---|
| **Response** | `{ results: [{ category, slug, name, excerpt }] }` grouped by category |
| **Auth** | Authenticated |

### `GET /rules/spells?level=&class=&school=`
List/filter spells from the 2024 SRD.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/spells/:slug`
Full spell detail (description, components, duration, concentration flag, etc.).

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/classes`
List all classes.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/classes/:slug`
Class detail including subclasses, features, and spell slot progression.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/conditions`
List all 2024 conditions.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/conditions/:slug`
Condition detail (effects, related conditions).

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/equipment`
List equipment and weapons.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/equipment/:slug`
Equipment detail (damage dice, properties, cost, weight).

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/feats`
List all feats.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `GET /rules/feats/:slug`
Feat detail.

| Field | Notes |
|---|---|
| **Auth** | Authenticated |

### `POST /rules/assistant`
AI rules Q&A. Accepts a natural language question; responds with a 2024 SRD-cited answer. Optionally accepts `characterId` so the AI can personalize the answer (e.g., "what's my spell attack bonus?").

| Field | Notes |
|---|---|
| **Request** | `{ question: string, characterId?: string, campaignId?: string }` |
| **Response** | `{ answer: string, citations: [{ rule, source }] }` |
| **Auth** | Authenticated |
| **Note** | Read-only — does not write to any campaign data. Distinct from the AI Scribe. |

---

## WebSocket / AppSync Events

Real-time state is delivered via AWS AppSync Events. The client subscribes to campaign-scoped channels on load and processes incoming events to update local UI state without polling.

**Channel naming pattern:** `/campaigns/{campaignId}`  
**Authentication:** AppSync uses the same Cognito JWT as the REST API. Subscriptions are validated server-side; players cannot subscribe to DM-only event channels.

### Campaign & Mode Events

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `campaign.mode_changed` | DM action | All members | `{ mode, activeEncounterId?, restType? }` |
| `session.ended` | Any member action | All members | `{ sessionId, endedAt }` |
| `session.summary_ready` | AI Lambda | All members | `{ sessionId, summary }` |

### Encounter Events

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `encounter.started` | DM action | All members | `{ encounterId, name, sessionId }` |
| `encounter.ended` | DM action | All members | `{ encounterId, endedAt }` |
| `encounter.turn_advanced` | DM or active player | All members | `{ round, currentTurnCombatantId, turnIndex }` |
| `encounter.turn_order_updated` | DM action | All members | `{ order: [combatantId, ...] }` |
| `encounter.initiative_set` | Player or DM | All members | `{ combatantId, initiative }` |
| `encounter.combatant_added` | Player or DM | All members | `{ combatant }` |
| `encounter.combatant_removed` | DM action | All members | `{ combatantId }` |
| `encounter.stats_shared` | DM action | All members | `{ encounterId, isShared: boolean }` |

### Combatant Events

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `combatant.hp_updated` | Player or DM | All members (enemy HP stripped for players) | `{ combatantId, hpCurrent, hpMax, hpTemp }` |
| `combatant.death_save_started` | System | All members | `{ combatantId, characterName }` |
| `combatant.death_save_recorded` | Player or DM | All members | `{ combatantId, successes, failures, isStable, isDead }` |
| `combatant.concentration_check_required` | System (on HP damage) | Affected player | `{ combatantId, spellName, dcRequired }` |
| `combatant.concentration_changed` | Player or DM | All members | `{ combatantId, spellName?, isActive }` |
| `combatant.condition_applied` | DM or Scribe | All members | `{ combatantId, condition, durationRounds? }` |
| `combatant.condition_removed` | DM or system | All members | `{ combatantId, condition }` |

### Scribe Events

| Event | Publisher | Subscribers | Payload |
| --- | --- | --- | --- |
| `scribe.processing` | API on entry receipt | Submitter + DM | `{ entryId, status: "processing" }` |
| `scribe.entry_processed` | AI Lambda | All members | `{ entryId, status: "resolved" \| "failed", summary?: string, parsedEvents?: [...] }` |
| `scribe.ambiguity_question` | AI Lambda | Submitter only | `{ entryId, question }` |
| `scribe.pending_review` | AI Lambda | DM only | `{ entryId, text, question }` |
| `scribe.confirmation_required` | AI Lambda | Submitter | `{ entryId, action, targetDescription }` |
| `scribe.flagged` | AI Lambda | DM only | `{ entryId, text, reason }` |
| `scribe.dm_entry_processed` | AI Lambda | DM only (private channel) | `{ entryId, status: "resolved" \| "failed", summary?: string }` |

### World Update Events

These are published by the AI Scribe Lambda after it applies changes to campaign world data, and by DM REST calls for inventory/currency.

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `world.npc_updated` | Scribe Lambda | All members | `{ npcId, name, changeType: "created" \| "updated" }` |
| `world.location_updated` | Scribe Lambda | All members | `{ locationId, name, changeType }` |
| `world.quest_updated` | Scribe Lambda | All members | `{ questId, title, changeType }` |
| `world.faction_standing_updated` | Scribe Lambda | All members | `{ factionId, standingValue, standingLabel }` |
| `world.inventory_updated` | Scribe Lambda or DM action | All members | `{ changeType: "added" \| "updated" \| "removed", itemId, name?, quantity? }` |
| `world.currency_updated` | Scribe Lambda or DM action | All members | `{ cp, sp, ep, gp, pp }` |

### Rest Events

Published during an active short rest. Long rest has no player-driven events — completion is signalled by `campaign.mode_changed`.

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `rest.hit_dice_spent` | Player or DM action | All members | `{ characterId, diceType, rollResult, hpRecovered, hpCurrent }` |
| `rest.player_ready` | Player action | All members | `{ userId, characterId, allPlayersReady: boolean }` |

### Character Events

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `character.resources_updated` | Player, DM, or System (on long rest) | All members | `{ characterId, spellSlots, features }` |

### Alert Events

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `alert.new` | System | Target user only | `{ alertId, type, title, message, navigateTo? }` |

**Alert types** map to FR-49 and FR-50:

| Type | Recipient |
|---|---|
| `combat_starting` | All players |
| `your_turn` | Active player |
| `concentration_check` | Concentrating player |
| `death_save` | Player at 0 HP |
| `condition_applied` | Affected player |
| `rest_starting` | All players |
| `scribe_update` | All players |
| `removed_from_initiative` | Affected player |
| `player_at_zero_hp` | DM |
| `player_failed_death_saves` | DM |
| `all_players_ready` | DM |
| `ambiguous_scribe_entry` | DM |

### Dice Prompt Events

Dice prompts are ephemeral real-time events — they are never persisted to the database. They are published to a targeted user-scoped channel.

| Event | Publisher | Subscribers | Payload |
|---|---|---|---|
| `dice.prompt` | System (triggered by encounter state changes) | Target player | `{ promptId, dieType, purpose, modifier, modifierBreakdown }` |

**Trigger conditions** (FR-47):

The `promptId` field in the payload is a one-time token. The client submits the dice result to the corresponding REST endpoint listed below — the promptId is not sent back; the correct endpoint is determined by the prompt purpose.

| Trigger | Die | Purpose | Submit result to |
|---|---|---|---|
| Combatant added to encounter | d20 | Initiative | `PATCH .../combatants/:id/initiative` with `{ initiative: total }` |
| Player's turn begins (attack available) | d20 + damage dice | Attack | Player manually updates target HP via `PATCH .../combatants/:id/hp` |
| Concentration check required | d20 | CON save | `POST .../combatants/:id/concentration-save` with `{ roll: d20Result }` |
| Combatant reaches 0 HP | d20 | Death save | `POST .../combatants/:id/death-save` with `{ roll: total }` |
| Short rest begins | Class hit die | Hit Die | `POST .../rest/hit-dice` with `{ characterId, diceType, rollResult }` |
| Ability check requested | d20 | Ability check | No API call — informational prompt only; player acts based on result |
| Saving throw requested | d20 | Saving throw | No API call — informational prompt only; DM adjudicates |
