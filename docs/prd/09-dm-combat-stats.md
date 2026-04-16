# DM Combat Stats View

Requirements covering DM-only access, encounter tracking, live scribe-fed stats, manual entry, tracked stat types, encounter summaries, session/campaign rollups, and the enemy roster (FR-17 through FR-24).

---

## FR-17 — DM View Access

Dedicated DM View accessible only to DM role; Combat Stats is one section within it

## FR-18 — Encounter Tracking

Each encounter named/auto-labeled; all combat stats scoped to active encounter; ended encounters archived

**Encounter History (DM):** The DM view includes a "Combat History" tab listing all past encounters for the campaign via `GET /campaigns/:id/encounters`. Each row shows: encounter name, session name, date, duration (computed from `startedAt`/`endedAt`), and the MVP character name from the encounter stats. Tapping a row opens the archived encounter stats panel (read-only). Players do not see this tab.

## FR-19 — Live Combat Entry via Scribe

AI Scribe pipes combat stat data to DM in real time: damage dealt/taken, kills, healing

## FR-20 — Manual Entry

- The DM has a quick-entry form in the Combat Stats panel; DM entries are tagged `source: "manual"`
- Players can also log their own combat stats from their turn screen during an active encounter (FR-75): damage dealt, healing done, kill/KO — tagged `source: "player_self_report"`
- All entry sources (manual, player self-report, scribe-parsed) are visible to the DM in the Combat Stats panel in real time

## FR-21 — Stats Tracked

Damage Dealt, Damage Taken, Healing Done, Kills/KOs, Enemy Damage Dealt

## FR-22 — Encounter Summary

MVP, punching bag, healer of the match, total kills, total damage. DM-only with optional share toggle.

**Computation (algorithmic, not AI-generated):** All summary values are derived by aggregating `combat_events` rows for the encounter at the time it ends. MVP = combatant with highest `damage_dealt` total; Punching Bag = highest `damage_taken`; Healer of the Match = highest `healing` total. Ties broken by combatant name alphabetically. No AI call is made for encounter summaries.

**Player visibility when shared:** When the DM toggles the share switch, `encounter.stats_shared` fires to all members with `{ encounterId, isShared: true }`. All players see a "Combat Results" panel slide up from the bottom of the combat view — non-blocking, dismissible. It displays: MVP (character name + total damage), Healer of the Match (character name + healing done), Total Kills, Total Damage. Enemy combatant names and individual enemy breakdowns are redacted. Players call `GET .../encounters/:id/stats` to fetch this data; the endpoint returns the player-safe subset when `isShared` is true. If a player dismisses the panel, it is gone for the session — there is no persistent way to reopen it (the DM can toggle share off and on again if needed).

## FR-23 — Session & Campaign Rollups

Session-level and campaign-level cumulative stats with charts

**Session rollup:** Accessible from the session history list — tapping "Stats" on an ended session opens a modal with aggregate data for all encounters in that session. Shows per-character totals (damage dealt, damage taken, healing done, kills) and encounter count. Data from `GET /sessions/:id/stats`.

**Campaign rollup (charts):** Accessible from a "Statistics" tab in the campaign sidebar (DM only). Four charts:

| Chart | Type | X-axis | Y-axis |
| --- | --- | --- | --- |
| Damage Dealt Over Time | Grouped bar | Session number | Total damage per character per session |
| Healing Done Over Time | Line | Session number | Healing total per character per session |
| Damage Taken Over Time | Grouped bar | Session number | Damage taken per character per session |
| Kill Count | Bar | Character name | Total kills across all sessions |

All chart data comes from `GET /campaigns/:id/stats` → `chartData` array. Each entry in `chartData` represents one session and contains per-character breakdowns. Charts are rendered client-side using the charting library chosen during implementation (not yet locked). DM-only; not shared with players.

## FR-24 — Enemy / NPC Roster for Combat

DM adds enemies with optional HP; app tracks current HP; defeated enemies attributed to last damaging player
