# Dice Prompts

Requirements covering the no-roll philosophy, dice prompt display, and contextual trigger conditions (FR-45 through FR-47).

---

## FR-45 — Philosophy

App never rolls dice — all rolls are physical. App surfaces contextual dice prompts at the right moment.

## FR-46 — Dice Prompt Display

Shows: die image, roll purpose, pre-calculated modifier, input field. Modal on mobile, dismissible.

**Prompt anatomy:**
- **Die image**: Stylized illustration of the die type (d20, d8, etc.) matching the design aesthetic
- **Purpose label**: Short description of what the roll is for (e.g., "Initiative", "Concentration Save: Bless", "Death Save")
- **Modifier display**: Pre-calculated modifier shown with sign (e.g., "+4") and an expandable breakdown (e.g., "+2 DEX, +2 Proficiency")
- **Input field**: Accepts only the raw die face value — the modifier is shown separately and applied server-side. For multi-die prompts (d20 + damage dice), separate input fields appear for each die.
- **Submit button**: Disabled until the input is valid (non-empty integer within the die's range)
- **Dismiss**: X button or swipe-down on mobile. Dismissing a prompt does not prevent the player from taking the action manually elsewhere in the UI.

**Prompt delivery:** Prompts are ephemeral AppSync events on a per-user channel. They are never stored. On reconnect, missed prompts are not re-delivered — the player must find the relevant UI element and enter values there.

## FR-47 — Contextual Prompt Triggers

Initiative (d20 + initiative mod), attack turn (d20 + attack dice), concentration save (d20 + CON mod), death save (d20), short rest hit die (class die + CON mod), ability check (d20 + ability mod), saving throw (d20 + save mod)

**Prompt-to-action mapping** — what happens when the player submits each prompt:

| Prompt | Trigger condition | Submit action |
|---|---|---|
| **Initiative** | Player combatant added to encounter | `PATCH .../combatants/:id/initiative` with `{ initiative: enteredTotal }` |
| **Attack** | Player's turn begins with attack action available | No direct API call — player manually updates target's HP via their character card after rolling. Prompt is informational scaffolding only. |
| **Concentration Save** | Concentrating combatant takes damage | `POST .../combatants/:id/concentration-save` with `{ roll: d20FaceValue }` — server applies CON mod and evaluates DC |
| **Death Save** | Combatant HP reaches 0 | `POST .../combatants/:id/death-save` with `{ roll: enteredTotal }` — server applies 2024 special rules (1 = 2 failures, 20 = restored to 1 HP) |
| **Hit Die (Short Rest)** | Short rest begins | `POST .../rest/hit-dice` with `{ characterId, diceType, rollResult: dieface }` — server adds CON mod and applies HP recovery |
| **Ability Check** | DM-triggered | No API call — informational prompt only. DM adjudicates the outcome. |
| **Saving Throw** | DM-triggered | No API call — informational prompt only. DM adjudicates the outcome. |

**Notes:**

- For the Attack prompt, the modifier breakdown shows attack bonus (to hit) on the d20 and damage dice with damage bonus separately. Neither result is submitted via API. After resolving their roll physically, the player logs their damage using the turn-screen combat stats entry form (FR-75) — they cannot update enemy HP directly (enemy HP is DM-only per FR-41). The DM sees the logged stat and updates the enemy combatant's HP from the DM view.
- For multi-die prompts (e.g., Attack), the Submit button is enabled only when all die inputs are filled.
