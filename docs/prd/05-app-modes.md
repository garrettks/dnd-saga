# App Modes

Requirements covering the three campaign modes (Exploration, Combat, Rest), mode transitions, and mode-specific behaviors (FR-35 through FR-38).

---

## FR-35 — Mode Overview

Three explicit modes: Exploration Mode (default), Combat Mode, Rest Mode. Current mode displayed persistently in campaign header.

## FR-36 — Mode Transitions

- Entering Combat: DM taps "Start Encounter"
- Exiting Combat: DM taps "End Encounter"; encounter summary generated
- Entering Rest: DM selects Short/Long Rest
- Exiting Rest: Ends automatically or DM closes it
- Only the DM can change app mode

## FR-37 — Exploration Mode Behavior

- AI Scribe fully active
- Rules Reference, My Spells, character inventory, and currency management all accessible
- Combat UI elements (turn order, initiative, enemy HP) hidden

**HP changes outside of combat:**

Players and the DM can modify HP during exploration for events like traps, environmental hazards, healing potions, or out-of-combat spells. The HP bar on every character card is tappable in exploration mode:

1. Player taps their HP bar → an inline HP editor appears showing current / max HP and a temp HP field
2. Player enters a positive number (healing) or negative number (damage) and taps Apply; app calls `PATCH /characters/:id` with `{ hpDelta: n }` — server applies the delta, clamps to [0, hpMax + tempHP], and fires `character.resources_updated` to all members
3. Temp HP is tracked separately: a "Set Temp HP" button below the editor calls `PATCH /characters/:id` with `{ hpTemp: n }` — temp HP is always replaced (not added), per 2024 rules
4. The DM can edit any character's HP from the DM view using the same flow

**Out-of-combat spell slot use:**

Players can expend spell slots during exploration (e.g., casting Detect Magic, using Healing Word). From My Spells, tapping a spell and selecting "Cast" decrements the appropriate slot via `PATCH /characters/:id/resources` — the same mechanism used in combat. No dice prompt is triggered for non-attack spells outside combat; the player resolves the effect manually.

**Resource tracking:**

Feature charges (Ki, Channel Divinity, Bardic Inspiration, etc.) can be decremented and incremented from the Combat Quick Reference panel (FR-29) during exploration — not just during combat. Changes call `PATCH /characters/:id/resources` with the updated feature entry.

## FR-38 — Rest Mode Flow

- Short Rest: Players prompted to spend Hit Dice
- Long Rest: HP restored to max; all spell slots restored
- Resource recovery follows 2024 SRD rules

**Short Rest Flow (step by step):**
1. DM selects "Short Rest" from the mode menu; app calls `POST /campaigns/:id/mode` with `{ mode: "rest", restType: "short" }`
2. `campaign.mode_changed` fires; all players receive a `rest_starting` alert and the UI transitions to the Rest screen
3. The Rest screen shows each player's character card with: current HP, hit die type, number of hit dice remaining, and CON modifier
4. A dice prompt (`dice.prompt`) fires to each player immediately: class hit die + CON modifier, purpose "Hit Die"
5. Player rolls their physical die, enters the result in the dice prompt input; app calls `POST /rest/hit-dice` with `{ characterId, diceType, rollResult }`; server applies CON modifier and caps at HP max; HP bar updates in real time via `rest.hit_dice_spent`
6. Player may spend multiple hit dice sequentially; the HP bar and "Hit Dice Remaining" counter update after each spend
7. When done, player taps "I'm Done" → app calls `POST /rest/ready`; the player's card shows a checkmark on the DM's view and on all members' rest screen
8. DM sees a progress tracker: "[2/4 players ready]"; when all players are ready, DM receives `all_players_ready` alert
9. DM taps "End Rest"; app calls `POST /campaigns/:id/mode` with `{ mode: "exploration" }`; rest state is cleared

**Long Rest Flow:**
1. DM selects "Long Rest" from the mode menu; app calls `POST /campaigns/:id/mode` with `{ mode: "rest", restType: "long" }`
2. All players receive a `rest_starting` alert; the UI shows a "Long Rest in progress" screen with no player input required
3. On DM confirming rest end via `POST /campaigns/:id/mode` with `{ mode: "exploration" }`, the server automatically:
   - Restores all player characters' HP to their `hpMax`
   - Restores all spell slots to their class maximums
   - Resets all feature charges (ki, Channel Divinity, etc.) to their maximums
   - Fires `character.resources_updated` for each character
4. Clients receive `character.resources_updated` events and update HP bars and resource pips without requiring a full reload

**Multi-Player Coordination:**
- The `GET /rest/active` endpoint lets any member poll current rest progress if they miss AppSync events (e.g., reconnecting mid-rest)
- Players who join mid-rest see the rest screen immediately with current state pre-loaded
