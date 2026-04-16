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

- AI Scribe fully active; HP/resource editing limited to manual corrections
- Rules Reference and My Spells accessible; Combat UI elements hidden

## FR-38 — Rest Mode Flow

- Short Rest: Players prompted to spend Hit Dice
- Long Rest: HP restored to max; all spell slots restored
- Resource recovery follows 2024 SRD rules
