# Combat Mode

Requirements covering initiative entry, turn order tracking, live HP tracking, death saves, concentration tracking, and conditions (FR-39 through FR-44).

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

## FR-43 — Concentration Tracking

- App flags concentration when a concentration spell is cast
- Concentration save prompted when concentrating player takes damage
- Failed save drops concentration; dropped automatically on unconscious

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
