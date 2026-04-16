# 5.5e Rules Engine

Requirements covering the rules data source, coverage scope, integration with character sync and AI Scribe, and the rules reference UI (FR-12 through FR-16).

---

## FR-12 — Rules Data Source

- App uses the 2024 SRD 5.2 ruleset (5.5e) as canonical rules reference
- Sourced from dnd5eapi.co /api/2024 endpoint; SRD 5.2 dataset bundled locally as fallback
- Active rules source configurable
- Attribution to WotC's SRD 5.2 under CC-BY-4.0 displayed in app

## FR-13 — Rules Coverage

Rules engine provides reference data for: Spells, Classes & Subclasses, Species, Feats, Equipment & Weapons, Conditions, Actions in Combat

## FR-14 — Rules Integration with Character Sync

- On DDB sync, app validates character data against 2024 rules
- Validation warnings surfaced as non-blocking notices

## FR-15 — Rules Integration with AI Scribe

- AI Scribe has access to rules engine when processing entries
- Does not invent rule interactions — flags ambiguity rather than guessing

## FR-16 — Rules Reference UI

- Players and DM can look up any rules entry via a Rules Reference panel
- Search by keyword across all rules categories
- Results display 2024 SRD wording
