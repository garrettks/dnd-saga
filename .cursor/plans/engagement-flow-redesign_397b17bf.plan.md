---
name: engagement-flow-redesign
overview: Redesign combat into an explicit, strictly-gated three-phase flow (rolling_initiative → active → ended) with a shared active-turn action sheet that auto-resolves mechanics — HP deduction on hits, inventory consumption on items, spell-slot + spell-effect resolution, and transient conditions (Dodge/Help/Hide/Dash/Disengage) honored by the attack resolver — for both players and DM-controlled enemies.
todos:
  - id: migration
    content: "Add migration 020: encounters.phase, raw initiative roll columns, and transient_effects table"
    status: completed
  - id: backend-initiative
    content: Refactor PATCH initiative to {d20, modifier}, auto-transition phase on last roll, emit initiative_set + phase_changed
    status: completed
  - id: backend-enemy-prompt
    content: Add POST initiative/prompt-enemies (single DM prompt) and POST initiative/bulk
    status: completed
  - id: backend-gating
    content: Gate turn/next and turn-action on phase==='active'; set phase='ended' on end; expire transient effects on turn advance
    status: completed
  - id: backend-transient-actions
    content: Extend POST turn-action to apply Dodge/Help/Hide/Dash/Disengage as transient effects; teach attackFromSheet + OA to honor them
    status: completed
  - id: backend-use-item
    content: "Add POST turn-action kind=use_item: decrement character/party inventory, auto-heal on healing potions, publish inventory + hp events"
    status: completed
  - id: backend-cast-spell
    content: "Add POST .../cast-spell: consume spell slot, resolve SRD damaging spells (attack vs AC or save-for-half), apply damage + conditions, publish events"
    status: completed
  - id: realtime
    content: Dispatch phase_changed, initiative_set, transient_effect_changed, spell_cast in appsync.ts; extend store slices
    status: completed
  - id: player-initiative-ui
    content: Rewrite InitiativeEntry to collect raw d20 and show auto-computed total
    status: completed
  - id: shared-status
    content: Build InitiativeStatusPanel shown during rolling phase to DM and players
    status: completed
  - id: dm-roll-panel
    content: Replace InitiativePromptLauncher with RollInitiativePanel + EnemyInitiativeDialog bulk sheet
    status: completed
  - id: dm-phase-switch
    content: Make DmCombatPanel phase-aware (rolling vs active layouts) and surface a DM action sheet on active enemy turns
    status: completed
  - id: action-sheet-upgrade
    content: Extend TurnActionSheet to call the new backend endpoints (use_item picks from inventory, cast_spell picks from spell list with slot level selector) instead of just logging
    status: completed
  - id: player-turn-ux
    content: In CombatView, auto-open TurnActionSheet on turn start and show waiting state otherwise
    status: completed
  - id: turn-banner
    content: Add campaign-wide active-turn banner surfacing 'Round N — {Name}'s turn' with transient-effect badges
    status: completed
isProject: false
---

## Problem with current flow

Encounters have no explicit phase; players enter a pre-totaled initiative number (double-count risk); there is no DM "roll all enemies" prompt (only per-row manual entries in [InitiativePromptLauncher.tsx](frontend/src/components/combat/dm/InitiativePromptLauncher.tsx)); turns can be advanced before initiatives are complete; and the action sheet is behind a "Take Turn" button rather than being pushed to the active player.

## Target state machine

```mermaid
flowchart LR
    create[Create encounter] --> rolling[phase: rolling_initiative]
    rolling -->|all initiatives submitted| active[phase: active, currentTurn = highest init]
    active -->|nextTurn loops| active
    active --> ended[phase: ended]
```

Gate: `/encounters/:id/turn/next` returns 409 unless `phase === 'active'`. Phase auto-flips to `active` (and `current_turn_combatant_id` auto-seeds to the top-initiative combatant) on the same transaction that writes the final missing initiative.

## Backend

- New migration `backend/migrations/020_combat_phases.sql`: add `encounters.phase TEXT NOT NULL DEFAULT 'rolling_initiative' CHECK (phase IN ('rolling_initiative','active','ended'))`; backfill existing rows (`ended` if `status='ended'`, else `active`). Add `combatants.initiative_d20 INT`, `combatants.initiative_modifier INT` so we preserve the raw roll for transparency.
- [backend/src/routes/encounters.ts](backend/src/routes/encounters.ts):
  - `POST /encounters` sets `phase='rolling_initiative'` and no longer relies on `current_turn_combatant_id` being null as a proxy.
  - Replace `PATCH .../initiative` body with `{ d20: number, modifier?: number }` (keeps a legacy `{ initiative }` path for DM override). Compute `initiative = d20 + modifier`, store all three columns, publish `encounter.initiative_set`. Inside the same transaction, if every non-defeated combatant has `initiative IS NOT NULL`, flip `phase='active'` and set `current_turn_combatant_id` to the max-initiative row, publish `encounter.phase_changed` + `encounter.turn_advanced`.
  - New `POST .../initiative/prompt-enemies`: emits a single `dice.prompt` to the DM user with `meta.kind='enemy_initiative'` and a payload listing every enemy/NPC with its modifier so the client can render one bulk sheet.
  - New `POST .../initiative/bulk` (DM only): `{ rolls: Array<{ combatantId, d20 }> }` — writes all enemy/NPC initiatives in one transaction, re-uses the same auto-transition logic.
  - `POST .../turn/next` and `POST .../turn-action`: return 409 if `phase !== 'active'`.
  - `POST .../end`: set `phase='ended'`.
- [backend/src/events.ts](backend/src/events.ts) / [backend/src/types/index.ts](backend/src/types/index.ts): add `encounter.phase_changed` and `encounter.initiative_set` types; include `phase` on `Encounter` / `EncounterSummary`.

## Realtime

- [frontend/src/lib/appsync.ts](frontend/src/lib/appsync.ts): handle `encounter.phase_changed` and `encounter.initiative_set` by invalidating the encounter detail query and updating `campaignMode`/turn state in the Zustand store (today only `encounter.turn_advanced` updates the store instantly).
- [frontend/src/store/index.ts](frontend/src/store/index.ts): add `encounterPhase` and `setEncounterPhase` to the combat slice.

## Player UX — rolling initiative

- Rewrite [frontend/src/components/combat/InitiativeEntry.tsx](frontend/src/components/combat/InitiativeEntry.tsx) to ask for the **raw d20** only, show modifier prominently, and live-compute the final total. Submit payload becomes `{ d20, modifier }`.

```tsx
<label>Number shown on your d20</label>
<Input value={d20} onChange={...} />
<div>+ {modifier} bonus  =  <b>{d20 + modifier}</b></div>
<Button>Submit initiative ({d20 + modifier})</Button>
```

- New shared `InitiativeStatusPanel` visible to everyone while `phase === 'rolling_initiative'`: lists each combatant with "Rolled: 18" or "Waiting…", mirroring the server submission state. Players who have not yet rolled see the `DicePromptSheet` auto-open (already wired via `dice.prompt`).

## DM UX — rolling initiative

- Replace [InitiativePromptLauncher.tsx](frontend/src/components/combat/dm/InitiativePromptLauncher.tsx) with a single-screen `RollInitiativePanel` that:
  - Auto-fires `prompt-all` + `prompt-enemies` on first render of a new encounter.
  - Shows a "Roll for enemies" card that opens a new `EnemyInitiativeDialog` (one row per enemy/NPC: modifier pill, d20 input, computed total, "Submit all" → `initiative/bulk`).
  - Shows the same `InitiativeStatusPanel` so the DM can see which players still need to submit and resend prompts.
- [DmCombatPanel.tsx](frontend/src/components/combat/dm/DmCombatPanel.tsx) becomes phase-aware: render `RollInitiativePanel` when `phase==='rolling_initiative'`, and the existing turn UI (`EngagementManager`, `TurnOrderList`, `DmCombatantRow`, end-turn controls) only when `phase==='active'`.

## Active turn UX — everyone

- [CombatView.tsx](frontend/src/components/combat/CombatView.tsx):
  - While `phase==='rolling_initiative'`, render `InitiativeStatusPanel` plus instructions ("Waiting for everyone to roll…").
  - While `phase==='active'`, add a top banner "Round N — {ActiveName}'s turn". If `isMyTurn`, auto-open [TurnActionSheet.tsx](frontend/src/components/combat/TurnActionSheet.tsx) when `currentTurnCombatantId` becomes mine (effect watching that id). Replace the "Take Turn" button with a subtler "Actions" re-opener. If it is not my turn, show a disabled-state card "Waiting on {ActiveName}…".
- Non-active players and the DM already receive `encounter.turn_advanced`; that event keeps their banners in sync. Ensure [TopModeBanner.tsx](frontend/src/components/campaign/TopModeBanner.tsx) (or a new small `CombatTurnBanner`) surfaces "It's {Name}'s turn" campaign-wide so it is visible outside the gameplay tab too.
- The action menu itself is already rich enough (`TurnActionSheet` covers Move/Attack/Dash/Disengage/Dodge/Help/Hide/Ready/Search/Use Item/Other + End Turn); no new action catalog work is needed.

## Action auto-resolution

Today only `POST .../attacks/from-sheet` is a real resolver (advantage from conditions, d20 vs AC, resist/immune/vuln, HP update, concentration saves, defeat). The other action kinds on [TurnActionSheet.tsx](frontend/src/components/combat/TurnActionSheet.tsx) (`dodge`, `help`, `hide`, `dash`, `disengage`, `use_object`, `cast_spell`) only call `logTurnAction` — they don't change game state. This section closes that gap.

### 1. Transient combat effects (Dodge / Help / Hide / Dash / Disengage)

New table in migration 020:

```sql
CREATE TABLE combatant_transient_effects (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  encounter_id   UUID NOT NULL REFERENCES encounters(id) ON DELETE CASCADE,
  combatant_id   UUID NOT NULL REFERENCES encounter_combatants(id) ON DELETE CASCADE,
  target_id      UUID REFERENCES encounter_combatants(id) ON DELETE CASCADE,  -- for Help
  kind           TEXT NOT NULL CHECK (kind IN ('dodging','helping','hidden','dashing','disengaging','advantage_next_attack','disadvantage_next_attack')),
  expires_on_combatant_id UUID,   -- effect ends when THIS combatant's next turn begins
  expires_on_event        TEXT,   -- 'next_attack' | 'next_turn_start' | 'start_of_own_turn'
  round_applied  INT NOT NULL,
  metadata       JSONB
);
```

`POST .../turn-action` in [encounters.ts](backend/src/routes/encounters.ts) gains a switch on `kind`:
- `dodge` → inserts `dodging` on self, `expires_on_combatant_id = self`, `expires_on_event='start_of_own_turn'`.
- `help` → inserts `advantage_next_attack` on `target_id` (ally), `expires_on_event='next_attack'`.
- `hide` → logs a stealth check (reuses `dice.prompt`); on submission the backend inserts `hidden` on self, ends when they attack or are detected.
- `dash` → inserts `dashing` and doubles the turn's `movement_remaining_ft` on the combatant row.
- `disengage` → inserts `disengaging` on self until end of turn; OA logic (the `encounter.opportunity_offered` publisher inside the turn-action movement branch) skips combatants with `disengaging`.

Extend the advantage calculation block in `attacks/from-sheet` (currently at `/Users/garrett/Code/DnD/backend/src/routes/encounters.ts:1589-1611`) to also read transient effects:

```ts
const effects = await query(`SELECT kind, combatant_id, target_id FROM combatant_transient_effects
  WHERE encounter_id=$1 AND combatant_id IN ($2,$3)`, ...);
if (targetHas('dodging'))        disadvPoints++;
if (attackerHas('hidden'))       advPoints++;
if (attackerHelpedBy(target))    advPoints++;  // consumes the help effect on hit/miss
```

On `POST /turn/next`, the same transaction cleans up effects whose `expires_on_event='start_of_own_turn'` when the active combatant becomes them, and any `advantage_next_attack` that has been consumed.

### 2. Use Item (consume inventory, auto-heal)

Inventory lives in two places: `characters.inventory` JSONB (per-PC) and `party_inventory` (shared). Scope:

- Add `POST /v1/campaigns/:campaignId/encounters/:encounterId/combatants/:combatantId/use-item` taking `{ itemId | characterInventorySlug, d20?, healingDice? }`.
- If the item is in `party_inventory`: decrement `quantity`; delete row at 0; publish `world.inventory_updated`.
- If it's a per-character consumable on `characters.inventory`: mutate the JSONB array (decrement/remove matching slug) via `jsonb_set` / manual read-modify-write; publish `character.inventory_updated` (new event).
- Detect healing via `slug IN ('potion-of-healing','potion-of-greater-healing',...)` or `description ILIKE '%restore%hit points%'`; if healing, accept `healingDice` from the client (player rolls 2d4+2, etc.), add to `hp_current` bounded by `hp_max`, publish `combatant.hp_updated` with `changeType='heal'`.
- Otherwise mark the item used in `encounter_turn_actions` and publish a `encounter.item_used` event for the DM narration feed.

Frontend: [TurnActionSheet.tsx](frontend/src/components/combat/TurnActionSheet.tsx) `use_object` case opens a new `UseItemDialog` that lists the character's consumables + party inventory, with a small dice entry for healing items (re-using `InitiativeEntry`'s raw+modifier UX pattern).

### 3. Cast Spell (consume slot, resolve effect)

- New endpoint `POST .../cast-spell` taking `{ casterId, spellName, slotLevel, targetIds[], d20?, damageDice?, saveRoll? }`.
  - Load the spell from `characters.spells[]` (array of `{ name, level, ... }`); reject if not known and level > 0 cantrip.
  - Decrement `characters.spell_slots[slotLevel]` via read-modify-write JSONB; reject at 0.
  - Resolve by spell kind — minimal viable resolver reads a small built-in table of the 15-20 most common SRD damaging spells keyed by lowercased name (e.g. `fire-bolt`, `magic-missile`, `burning-hands`, `cure-wounds`, `sacred-flame`, `eldritch-blast`, `shield-of-faith`):

```ts
const SPELL_RESOLVERS: Record<string, SpellResolver> = {
  'fire bolt':      { kind: 'attack_roll', damageType: 'fire',      baseDice: '1d10', scaling: { 5: '2d10', 11: '3d10', 17: '4d10' } },
  'magic missile':  { kind: 'auto_hit',    damageType: 'force',     perMissile: '1d4+1', missiles: (lvl) => 2 + lvl },
  'burning hands':  { kind: 'save_half',   save: 'dex',             baseDice: '3d6', scaling: (lvl) => `${3 + (lvl - 1)}d6` },
  'cure wounds':    { kind: 'heal',        baseDice: '1d8', modifier: 'spellMod', scaling: (lvl) => `${lvl}d8` },
  ...
};
```

  - `attack_roll`: re-use the existing resolver by constructing an attack profile from the spell (attack bonus = spell attack bonus from character sheet) and calling the shared attack-resolution code.
  - `save_half`: DM enters target saves (or client sends per-target `saveRoll`); full damage on fail, half on success.
  - `auto_hit`: no roll, apply `missiles × perMissile` damage.
  - `heal`: add HP bounded by max.
- Publish `encounter.spell_cast` with caster, name, slot level, targets, damage totals for the DM feed.
- Anything not in the resolver table falls through to a narration-only path (logs the spell + slot consumption, lets the DM narrate the effect).

Frontend: `cast_spell` case in [TurnActionSheet.tsx](frontend/src/components/combat/TurnActionSheet.tsx) opens a new `CastSpellDialog`:
1. List known spells from `character.spells`, grouped by level, with slot remainder pills.
2. Slot-level radio (default lowest available slot ≥ spell level).
3. Target picker (combatant list).
4. If spell needs an attack roll or damage dice, reuse [CharacterAttackDialog.tsx](frontend/src/components/combat/CharacterAttackDialog.tsx)'s dice-face entry pattern.

### 4. DM active-turn action sheet

When it's an enemy's turn, [DmCombatPanel.tsx](frontend/src/components/combat/dm/DmCombatPanel.tsx) now renders the same `TurnActionSheet` reparented for the active enemy/NPC, so the DM can pick Dodge/Dash/Disengage and hit the same endpoints. Attack flows already work from the DM via `/attacks/from-sheet` when target is selected; we wrap them behind the new sheet too.

### 5. Event + UI surfacing of effects

- [frontend/src/lib/appsync.ts](frontend/src/lib/appsync.ts) dispatches `encounter.transient_effect_changed` and `encounter.spell_cast` → invalidate the encounter query.
- [CombatantCard.tsx](frontend/src/components/combat/CombatantCard.tsx) and [DmCombatantRow.tsx](frontend/src/components/combat/dm/DmCombatantRow.tsx) render small badges for active effects (`Dodging`, `Dashing`, `Hidden`, `Helped`) sourced from the new table.
- HP changes already flow through `combatant.hp_updated` → the card already updates; no new wiring.

## Rollout notes

- The `initiative` PATCH stays backward compatible (accepts either `{d20,modifier}` or legacy `{initiative}` for DM override of already-set values via [DmCombatantRow.tsx](frontend/src/components/combat/dm/DmCombatantRow.tsx)).
- No data loss for in-progress encounters; migration backfills `phase='active'` for live ones so they do not get trapped in the rolling phase.
- Spell resolver table is intentionally limited to the common SRD damaging + healing spells; expansion is additive — unknown spells still cast (slot consumed) but rely on DM narration, so no spell blocks progress.
- `characters.inventory` JSONB mutations are read-modify-write guarded by the character's `updated_at` to avoid lost writes during simultaneous edits.