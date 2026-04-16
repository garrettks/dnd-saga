# D&D Beyond Character Sync

Requirements covering character identification, the sync button, data mapping, conflict resolution, and error handling for D&D Beyond integration (FR-01 through FR-05).

---

## FR-01 — Character Identification

- User can link a character by pasting a full DDB character URL or entering a numeric character ID
- App parses the character ID from a URL automatically
- Linked character ID saved to character profile

## FR-02 — Sync Button

- A clearly labeled "Sync from D&D Beyond" button on the character sheet view
- Pressing it fetches from the DDB character JSON endpoint using the stored character ID
- Button shows a loading state during the request
- On success, UI reflects updated data immediately without a page reload

## FR-03 — Data Mapping

All available data from the DDB character JSON is mapped to the app's character model:

- Core ability scores (STR, DEX, CON, INT, WIS, CHA) and modifiers
- HP (current, max, temporary), AC, Speed, Initiative
- Proficiency bonus, saving throws, skill proficiencies
- Spells known/prepared, spell slots (total and remaining)
- Equipment and inventory items
- Class, subclass, level, background, race/species
- Features, traits, and feats
- Currency
- Unmapped fields stored in a raw JSON blob

## FR-04 — Conflict Resolution

- DDB data always wins — all local character data overwritten on sync
- No confirmation dialog required
- Timestamp of last successful sync displayed on character sheet

## FR-05 — Error Handling

- If fetch fails, existing local data preserved unchanged
- User-facing error message shown
- Raw error objects/stack traces never shown to users
