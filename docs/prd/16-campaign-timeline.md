# Campaign Timeline

Requirements covering how all campaign members read, search, and navigate the shared campaign record (FR-80 through FR-83).

---

## FR-80 — Timeline Structure & Layout

The Campaign Timeline is the primary read surface for the shared campaign record. It is accessible to all campaign members at all times via the "Timeline" tab in the campaign navigation.

**Organization:**

- Entries are grouped by session, with the most recent session expanded by default and all prior sessions collapsed
- Each session group shows a header with the session name, date, and a one-line AI-generated summary (from FR-10) if available
- Within a session group, entries are listed chronologically, oldest first
- The current active session (if one is in progress) is pinned at the top with a "Live" badge; new entries appear in real time via AppSync without requiring a manual refresh

**Entry types and visual treatment:**

| Entry type | Display |
| --- | --- |
| Story event | Standard text entry with timestamp |
| NPC introduced | Avatar icon + NPC name as a tappable link → NPC detail drawer |
| NPC updated | Small diff-style indicator showing what changed |
| Location updated | Map pin icon + location name as a tappable link → location detail drawer |
| Quest added / updated | Scroll icon + quest name as a tappable link → quest detail drawer |
| Faction standing changed | Faction name + standing label (e.g., "Hostile → Unfriendly") |
| Inventory change | Backpack icon + item name and quantity delta |
| Currency change | Coin icon + denomination and amount delta |
| Combat highlight | Sword icon + encounter name; expands to show encounter summary if shared by DM (FR-22) |

Tapping any entity name (NPC, location, quest) opens its detail drawer without navigating away from the timeline.

## FR-81 — Search and Filter

- A search bar at the top of the Timeline tab performs full-text search across all entry text for the campaign
- Search is local (client-side) against a pre-fetched index for the current and last two sessions; older sessions are searched via `GET /campaigns/:id/timeline/search?q=`
- Results are displayed in a flat list (session grouping removed), each result showing the session name and date as context
- Filter chips below the search bar allow narrowing by entry type: All (default), Story, NPCs, Locations, Quests, Factions, Inventory, Combat
- Active filters persist within the session but reset on navigation away from the Timeline tab

## FR-82 — Entity Detail Drawers

Tapping an entity link (NPC, location, quest, faction) from the timeline opens a detail drawer from the bottom of the screen without navigating away. The drawer shows the current state of that entity — not a historical snapshot — so players always see the most up-to-date information.

**NPC drawer contents:** Name, last known location, player-visible notes, and a chronological list of timeline entries that mention this NPC (linked entries, not full text — tap to jump to the entry in the timeline).

**Location drawer contents:** Name, description, player-visible notes, parent location if applicable, and linked timeline entries.

**Quest drawer contents:** Name, status (active / completed / failed), description, associated NPCs and factions (tappable), and linked timeline entries.

All drawers are read-only for players. The DM sees the same drawer but with an Edit button that opens the entity in a full-screen edit form.

## FR-83 — Campaign Summary Panels

**NPC Roster panel:** A dedicated "NPCs" tab (separate from Timeline) lists all NPCs the party has encountered, sorted alphabetically. Each row shows name, last known location, and status (alive / unknown / deceased). Tapping opens the NPC detail drawer (FR-82).

**Locations panel:** A "Locations" tab lists all recorded locations in a hierarchy (parent → child). Each location shows whether the party is currently there (`is_current_party_location`). Tapping opens the location detail drawer.

**Quest Log panel:** A "Quests" tab shows active quests first, then completed/failed. Each quest row shows name, status badge, and associated faction if any. Tapping opens the quest detail drawer.

**Faction Standings panel:** A "Factions" tab shows each faction with a standing bar (visual rendering of the -100 to +100 scale from the data model), the label (Hostile / Unfriendly / Neutral / Friendly / Allied), and last updated date.

All four panels are read-only for players. They are accessible in all campaign modes.
