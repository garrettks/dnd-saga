# Character Management

Requirements covering personal inventory management, currency tracking, and the player's personal notes journal (FR-84 through FR-86). These features live on each player's character sheet view, visible only to that player (and the DM where noted).

---

## FR-84 — Personal Inventory Management

Each character has a personal inventory separate from the party's shared inventory (FR-09). The character sheet includes an **Inventory** tab showing all items carried by that character.

**Viewing inventory:**

- Items are grouped into two sections: **Equipped** (items currently worn or wielded) and **Carried** (everything else)
- Each item row shows: name, quantity, and weight if known (synced from DDB)
- Items synced from D&D Beyond display a DDB badge; manually added items display a pencil badge
- Tapping an item opens an item detail drawer. If the item has a matching SRD slug, the drawer shows the full rules entry (tap-to-lookup, FR-25). If not, it shows the player-entered description

**Adding items manually:**

1. Player taps "Add Item" → a bottom sheet appears with fields: Name (required), Quantity (default 1), and an optional Description
2. On save, app calls `POST /characters/:id/inventory` with `{ name, quantity, description }`
3. The new item appears immediately in the Carried section without a reload

**Editing and removing items:**

- Long-press or swipe an item row → reveals "Edit" and "Remove" actions
- Edit opens the same bottom sheet pre-filled with current values; saves via `PATCH /characters/:id/inventory/:itemId`
- Remove calls `DELETE /characters/:id/inventory/:itemId`; no confirmation required for items that were manually added. DDB-synced items prompt: "This item will be re-added on your next D&D Beyond sync. Remove anyway?"

**Equipping items:**

- Tap an item row → item detail drawer opens → "Equip" / "Unequip" button at the bottom
- Equipped items move to the Equipped section and are visually highlighted on the character card
- App calls `PATCH /characters/:id/inventory/:itemId` with `{ equipped: true/false }`; `character.resources_updated` fires to all members so the DM's view stays current

**Transferring to party inventory:**

- Item detail drawer has a "Move to Party Chest" button
- Tapping calls `POST /campaigns/:id/inventory` with the item data and `DELETE /characters/:id/inventory/:itemId`
- The action is recorded as a scribe-parseable event — it appears in the campaign timeline as an inventory change entry ("Transferred [item] to party inventory")
- Taking from the party chest works in reverse: in the Party Chest panel, tapping "Take" on an item moves it to the player's personal inventory

**DM visibility:** The DM can view any character's inventory from the DM View (read-only). The DM cannot directly edit player inventories; inventory changes must come from the player or through the Scribe.

## FR-85 — Currency Tracking

Each character tracks their personal currency (CP, SP, EP, GP, PP). Party funds are a separate pool (FR-09) managed through the Scribe and visible in the campaign timeline.

**Currency display:**

- The character sheet shows a Currency section with the current balance for each denomination
- Balances synced from D&D Beyond update on each DDB sync

**Spending and receiving:**

1. Player taps any denomination row → an inline adjustment form appears with "+" and "−" buttons and a quantity input
2. Player enters an amount and taps "Spend" or "Receive"
3. App calls `PATCH /characters/:id/currency` with `{ denomination: "gp", delta: -5, note: "Paid for inn room" }` — the `note` field is optional but surfaced as a prompt ("What was this for?" with a Skip option)
4. The server applies the delta, rejects requests that would result in a negative balance, and appends to the transaction log
5. `character.resources_updated` fires; the DM's view reflects the updated balance in real time

**Transaction log:**

- A "History" link below the currency balances opens a transaction log drawer
- Shows the last 20 transactions for the character: denomination, amount (color-coded green/red), optional note, and session name
- Calls `GET /characters/:id/currency/history`
- The log is read-only; individual transactions cannot be deleted or edited (corrections must be made as new transactions)

**Converting currency:**

- A "Convert" button in the currency section opens a denomination converter: the player selects a source denomination and target denomination and enters an amount
- App calls `PATCH /characters/:id/currency` with a multi-field delta (e.g., `-10 gp, +100 sp`) in a single request
- Standard 5e exchange rates (1 GP = 10 SP = 100 CP, 1 PP = 10 GP) are applied by the server; the EP denomination is supported for tracking but the conversion UI treats 2 EP = 1 GP

**DM visibility:** The DM can see any character's currency from the DM View (read-only). The DM can also adjust currency directly from the DM View using the same adjustment form, tagged `source: "dm"` in the transaction log.

## FR-86 — Personal Character Notes

Each player has a private notes journal on their character sheet, visible only to them. The DM cannot read player notes, and no AI has access to them (the Character Advisor explicitly excludes personal notes per FR-79 engine spec).

**Notes tab:**

- A "Notes" tab on the character sheet opens a freeform text editor
- Supports basic formatting: bold, italic, bullet lists, and horizontal dividers — rendered as markdown
- Notes are auto-saved on every change with a debounce of 2 seconds; app calls `PATCH /characters/:id/notes` with `{ content: markdownString }`
- A "Last saved" timestamp shows in the top-right corner of the editor

**Session stamps:**

- A "Stamp Session" button inserts a formatted header at the cursor position: `## [Session Name] — [Date]`
- This lets players organize their notes by session without requiring separate documents

**Offline support:**

- Notes content is cached locally (PWA cache) so players can read and write notes while offline
- On reconnect, the client sends any pending `PATCH /characters/:id/notes` calls; last-write-wins with no conflict resolution (notes are a single document, not a list)

**Privacy enforcement:**

- The `GET /characters/:id` endpoint returns the `notes` field only when the requesting user is the character owner
- DM requests for character data (e.g., for the DM View) receive the character record with the `notes` field omitted
- AppSync events for `character.resources_updated` never include note content
