# Combat Mode

Requirements covering encounter start, enemy roster, turn progression, auto damage, initiative entry, turn order tracking, live HP tracking, death saves, concentration tracking, and conditions (FR-39 through FR-44, FR-87 through FR-89).

---

## FR-87 — Encounter Start Flow

"Start Encounter" is available from the campaign header whenever a session is active and the campaign is in Exploration mode. Tapping it opens a modal dialog with two modes:

### Mode A — Narrative Encounter

- No combat mechanics activated; app mode remains Exploration
- Creates a named encounter record for scoping scribe events and stats
- All players receive an `encounter.started` notification
- DM can escalate to Combat from within the encounter at any time via "Start Combat" in the encounter header

### Mode B — Combat Encounter

- Full Combat mode activated (FR-35/FR-36)
- Enemy setup step appears before the encounter begins (FR-88)
- Initiative dice prompts fire to all player combatants on encounter start

### Encounter Start Dialog flow

1. DM taps "Start Encounter" from the campaign header
2. Dialog opens with: **Encounter Name** (required, pre-filled "Encounter N"), and two mode buttons: **"Narrative"** and **"Combat"**
3. If **Combat** selected, the dialog advances to an enemy setup step (FR-88)
4. DM taps "Begin" → app calls `POST /campaigns/:id/encounters` with `{ name, mode: "narrative"|"combat", combatants: [...enemies] }`
5. `encounter.started` fires to all members
6. For Combat mode: campaign mode transitions to `"combat"`; initiative dice prompts fire to all player combatants; DM combat panel activates

---

## FR-88 — Enemy Roster & Enemy Stats

The DM can add enemies to an encounter from three sources, accessible from the enemy setup step in the Start Encounter dialog and from the DM's NPC/Persona panel at any time:

1. **SRD Library** — searchable list of 5.5e monsters with pre-populated stats. DM searches by name or CR, taps "Add to Encounter", and can edit stats before confirming.
2. **Saved Enemies** — DM's own roster of custom or previously used enemies. Accessible from Campaign Settings → Enemy Roster outside of combat, and from the enemy setup step during encounter start.
3. **Ad hoc** — DM taps "Add Custom Enemy" and fills in stats manually.

**Stats tracked per enemy combatant:**

| Stat | Required | Notes |
| --- | --- | --- |
| Name | Yes | |
| HP (max) | Yes | Current HP initialized to max |
| AC | Yes | Hidden from players by default; DM can toggle per-combatant |
| Initiative modifier | Yes | Used for initiative roll entry |
| Speed | No | ft., reference only |
| Creature type | No | Beast, Undead, Humanoid, etc. |
| Damage resistances | No | Multi-select from standard damage type list |
| Damage immunities | No | Multi-select |
| Damage vulnerabilities | No | Multi-select |
| Legendary Resistance count | No | Shown as a depletable counter on DM combat panel |
| CR | No | Reference only |

**AC visibility:** Each enemy combatant has a per-combatant `acVisible` toggle on the DM's combat panel. Default: hidden from players. When the DM toggles it visible, `encounter.ac_revealed` fires with `{ combatantId, ac }` — the enemy's row in the turn order shows their AC to all members. The DM can hide it again via the same toggle; `encounter.ac_hidden` fires to remove it from player views.

---

## FR-89 — Combat Turn Progression & Auto Damage

### Turn start

1. When the active turn advances to a player combatant, `encounter.turn_started` fires to that player with `{ combatantId, round }`
2. The active combatant's card pulses in the turn order for all members
3. An Attack dice prompt fires to the active player: d20 (attack roll) + damage dice, pre-calculated attack bonus and damage modifier shown with expandable breakdown

### Attack resolution

1. Player rolls physical dice, enters d20 face value and damage dice face values into the prompt
2. Player selects a target from the combatant list within the prompt UI
3. App submits to `POST .../encounters/:id/attacks` with `{ attackerId, targetId, d20FaceValue, damageDice: [...], advantage: "none"|"advantage"|"disadvantage" }`
4. Server computes attack bonus + d20, compares to target AC:
   - **Hit:** damage total + damage bonus computed; resistance/vulnerability/immunity applied by creature type; `PATCH .../combatants/:id` applies final damage; `combatant.hp_updated` fires to all members
   - **Miss:** `encounter.attack_missed` fires to all members; prompt closes with a "Miss" indicator; no HP change
5. For damage resistances or vulnerabilities, the server halves or doubles the computed damage before applying; immunity results in zero damage applied

### Advantage / Disadvantage

- Player toggles Advantage or Disadvantage on the dice prompt before submitting
- Advantage: two d20 input fields appear; server uses the higher value
- Disadvantage: two d20 input fields appear; server uses the lower value

### Multi-attack

- If the character has Extra Attack or similar features, the prompt shows "Attack 1 of N"
- After each attack resolves, a "Next Attack" button appears; player proceeds through each attack sequentially
- Player may tap "Skip Remaining" to end attacks early
- After all attacks, the turn screen shows action / bonus action / reaction trackers for the player to track manually

### End Turn

- Player taps "End Turn" → app calls `POST .../encounters/:id/turn/next`
- `encounter.turn_advanced` fires to all members; turn order updates; next combatant's turn begins

---

## FR-39 — Initiative Entry

- Players enter initiative total (physical d20 + modifier)
- DM enters initiative for enemies
- Tied initiative broken by modifier; further ties by DM drag-to-reorder

**Initiative Entry Flow:**
1. When a player character is added to the encounter, a `dice.prompt` fires to that player: d20, purpose "Initiative", modifier = initiative modifier (DEX mod + any bonuses)
2. The dice prompt appears as a modal slide-in. Simultaneously, the combatant's row appears in the turn order list with an "—" placeholder where initiative will be
3. Player rolls physical dice, enters the total in the input field on the prompt, taps Submit
4. App calls `PATCH .../combatants/:id/initiative` with `{ initiative: enteredTotal }` — the entered value is the full roll total (d20 result + modifier already applied by the player physically); the server stores it and re-sorts turn order
5. `encounter.initiative_set` fires; all members see the combatant slot in the turn order update to show the initiative value and sort into position
6. The DM may drag-reorder to break ties via `PATCH .../turn-order`; DM may also directly type initiative for any combatant, bypassing the dice prompt

## FR-40 — Turn Order Tracker

- Turn order visible to all; active combatant highlighted
- "End Turn" button for active player/DM; round counter displayed
- Defeated combatants struck through and removed

## FR-41 — Live HP Tracking

- Live HP bar: current/max/temp HP for each character
- Players update own HP; DM can update any character
- Enemy HP tracked by DM only — never shown to players
- Temporary HP depleted before regular HP

## FR-42 — Death Saves

- Character card enters Death Save mode at 0 HP
- 3 successes = stabilized; 3 failures = unconscious/dead
- Natural 20 = restored to 1 HP; Natural 1 = two failures (2024 rules)
- Death save tally visible to all campaign members

**Death Save UI Flow:**

1. Combatant HP reaches 0 → server automatically flips the character card to Death Save state; `combatant.death_save_started` fires to all members
2. All members see the character's card replace the HP bar with a death save tracker (three success pips, three failure pips, all empty)
3. Simultaneously, a `dice.prompt` fires to the downed player: d20, purpose "Death Save", no modifier
4. Player rolls their physical d20, enters the face value, taps Submit; app calls `POST .../combatants/:id/death-save` with `{ roll: d20FaceValue }`
5. Server applies 2024 rules:
   - Roll 1: counts as two failures
   - Roll 2–9: one failure
   - Roll 10–19: one success
   - Roll 20: combatant restored to 1 HP; death save state cleared
6. `combatant.death_save_updated` fires to all members with the updated tally; all members' views of the character card update the pip display in real time
7. After each roll (unless restored on a 20), another `dice.prompt` fires for the next save
8. On 3 successes: combatant stabilized; `combatant.stabilized` fires; card returns to HP bar showing 0 HP (stable); no further prompts
9. On 3 failures: combatant dies; `combatant.died` fires; card is struck through in the turn order; DM is notified via a DM alert (FR-50)

## FR-43 — Concentration Tracking

- App flags concentration when a concentration spell is cast via the casting flow below
- Concentration save prompted when concentrating player takes damage
- Failed save drops concentration; dropped automatically on unconscious

**Casting a Concentration Spell (setting concentration):**
1. Player taps a spell in My Spells that has the Concentration flag
2. A "Cast" button appears on the spell detail drawer
3. If the player is already concentrating on another spell, a warning appears: "Casting [new spell] will end your concentration on [current spell]. Continue?"
4. On confirm (or if no active concentration), app calls `POST .../concentration` with `{ spellName }` — concentration is set server-side
5. `combatant.concentration_changed` fires to all members; the concentration indicator (spell name) appears on the character card

**Concentration Check Resolution Flow:**
1. A concentrating combatant takes damage → server sends `combatant.concentration_check_required` to the affected player with `{ combatantId, spellName, dcRequired }`
2. Simultaneously, `dice.prompt` fires to the same player: d20, purpose "Concentration Save: [Spell Name]", modifier = character's CON save modifier (pre-calculated and included)
3. Player rolls their physical d20, enters the result in the dice prompt input field, and taps Submit
4. App calls `POST .../combatants/:id/concentration-save` with `{ roll: d20FaceValue }` — the server adds the CON save modifier and compares to DC
5. Server response: `{ saved: boolean, dc, totalWithModifier, concentrationDropped: boolean }`
6. If saved: dice prompt closes; a subtle "Concentration held" indicator pulses on the character card and fades
7. If failed: dice prompt closes; the concentration indicator is removed from the character card in real time via `combatant.concentration_changed`; a non-blocking banner informs the player their concentration on [Spell Name] was broken

**Automatic Concentration Drop Triggers:**
- Combatant reaches 0 HP → concentration dropped by server without a save prompt
- Encounter ends → all active concentration dropped by server
- Manual drop: player or DM can tap the concentration indicator on a character card and select "Drop Concentration" → calls `DELETE .../concentration`

## FR-44 — Conditions Tracker

- Full list of 2024 conditions; displayed as icons on character card
- Optional duration in rounds; auto-removes at expiry
- AI Scribe can apply conditions from natural language
