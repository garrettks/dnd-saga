# D&D Beyond Character Sync

Requirements covering character identification, the sync button, data mapping, conflict resolution, and error handling for D&D Beyond integration (FR-01 through FR-05).

---

## FR-01 — Character Identification

- Each player saves their D&D Beyond character URL to their character profile — stored once, used for all future syncs
- The URL is entered during the "Link Your Character" wizard (FR-33) and can be updated at any time from the character sheet
- App parses the numeric character ID from the URL automatically; the raw URL is also stored so it can be displayed back to the user
- The "Sync from D&D Beyond" button is always available on the character sheet, letting the player trigger a refresh at any time

**DDB API mechanism:** D&D Beyond does not have an official public API. The sync Lambda calls the unofficial character JSON endpoint (`character-service.dndbeyond.com/character/v5/character/{id}`) server-side. This endpoint is unauthenticated and widely used by the DDB community but is unofficial and subject to change without notice. The Lambda proxies the request to avoid CORS restrictions in the browser.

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
