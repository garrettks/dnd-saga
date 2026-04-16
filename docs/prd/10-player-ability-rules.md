# Player Ability & Rules Reference

Requirements covering tap-to-lookup, detail view contents, search panel, personalized spell list, combat quick reference, and the AI rules assistant (FR-25 through FR-30).

---

## FR-25 — Character Sheet Tap-to-Lookup

Every spell, ability, weapon, feat, class feature is tappable; opens detail drawer from rules engine

## FR-26 — Detail View Contents

Spells (full details + pre-calculated bonuses), Weapons (damage + bonuses), Class Features (usage limits), Feats, Conditions

## FR-27 — Search Panel

Full 2024 SRD keyword search; results grouped by category; "On My Sheet" badge for matching items

**"On My Sheet" badge implementation:** The character sheet response from `GET /characters/:id` includes a `slug` field on every spell, feature, feat, and inventory item (e.g., `{ name: "Fireball", slug: "fireball" }`). On character sheet load, the client builds an in-memory `Set<string>` of all slugs from the character's spells, features, and inventory. When rules search results arrive from `GET /rules/search`, each result's `slug` is checked against this Set — matches render the "On My Sheet" badge. The Set is invalidated and rebuilt on DDB sync and on any `character.resources_updated` event. If the character sheet has not been loaded yet, the badge is suppressed rather than showing stale data. Slug matching requires the DDB sync Lambda to populate slugs from the SRD API during sync (see data model dependency: GAP #7).

## FR-28 — Personalized Spell List

"My Spells" organized by level/cantrips; spell slots shown; slots can be marked used/recovered

**Spell slot state management:** Spell slots are session-scoped: the character object from `GET /characters/:id` returns both `spellSlots` (current available, an object keyed by level) and `spellSlotsMax` (class maximums, derived from level and class). The "My Spells" view renders each spell level as a row with a pip strip showing current availability. Filled pips = available; hollow pips = expended.

Tapping a filled pip marks that slot as used: app calls `PATCH .../characters/:id/resources` with the updated `spellSlots` object (decremented by 1 at the tapped level). Tapping a hollow pip recovers it (incremented by 1, capped at `spellSlotsMax`). `character.resources_updated` fires to all members so the DM's view stays current.

On long rest, the server restores all slots to their maximums and fires `character.resources_updated` — clients update pip displays automatically without requiring a manual reload. Slots persist until next long rest; short rests do not restore spell slots for most classes (Warlock's Pact Magic is an exception — handled by the same mechanism, with the DM manually triggering slot recovery via `PATCH .../resources` or via the Scribe).

## FR-29 — Combat Quick Reference

Actions, bonus actions, reaction; attack options; prepared spells by slot; class features with uses — optimized for one-handed phone use mid-combat

**Feature charge tracking:** Class features with limited uses (Ki points, Channel Divinity, Bardic Inspiration, Superiority Dice, Lay on Hands HP pool, etc.) are displayed as tap-to-decrement counters. Each feature row shows the feature name, current charges, and max charges (from the character sheet). Tapping the "−" button decrements, "+" increments. Changes call `PATCH .../characters/:id/resources` with the updated `features` array entry. The DM can also decrement/increment from the DM view. On short rest, some features recover — the DM or player manually uses the "+" button after rolling if applicable (the server does not auto-recover short-rest features; only long-rest features are auto-restored). Tapping the feature name opens the rules tap-to-lookup drawer (FR-25).

## FR-30 — AI Rules Assistant

Natural language rules Q&A; answers cite 2024 SRD; uses character data for personal questions; read-only, distinct from Scribe

## FR-79 — Character AI Advisor

A conversational AI assistant scoped to a single player's character and campaign experience. Distinct from the Rules Assistant (FR-30), which is stateless and rules-only — the Character Advisor retains session history and has access to both the character sheet and the campaign timeline.

**Access:** "Ask My Advisor" button on the character sheet, opening a full-screen chat drawer. Available during any campaign mode (exploration, combat, rest).

**What it can answer:**
- Character-specific rules questions using actual stat values ("What is my spell save DC?" / "How many attacks do I get with Extra Attack?")
- Inventory and resource questions ("What items do I have that deal fire damage?" / "How many Ki points do I have left?")
- Campaign-contextualized questions drawn from the player-visible timeline ("What did we learn about the Harpers?" / "When did we last visit Thornwall?")
- Class feature and spell interactions ("Can I use Misty Step while concentrating on Bless?")

**What it cannot do:**
- Write to any data store — fully read-only
- Access DM notes, other players' personal notes, or enemy stats
- Answer questions about events not recorded in the campaign timeline

**Conversation behavior:**
- Conversation history is session-scoped: persists within the current session, resets when the session ends
- The Advisor proactively uses character data for specifics rather than giving generic answers
- Tone is collaborative and slightly narrative (appropriate for a fantasy game context), unlike the neutral/functional Campaign Scribe

**Rate limit:** 20 queries per player per session. Limit is separate from the Rules Assistant counter.
