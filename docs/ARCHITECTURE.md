# Architecture & Data Model

AWS infrastructure, environment configurations, and the full relational data model for the D&D Campaign Web App.

---

## Frontend Stack

| Concern | Decision |
| --- | --- |
| Framework | Next.js (latest stable), `output: 'export'` — static site deployed to S3 + CloudFront as a PWA |
| UI Components | shadcn/ui — required default for all UI; custom components only when no shadcn primitive exists |
| Styling | Tailwind CSS — utility-first, co-located with components |
| Animation | Framer Motion (component transitions) + Tailwind `animate-*` (micro-interactions) |
| Color Mode | Dark mode only — theme via CSS variables in Tailwind config |
| Icons | Lucide React |
| State Management | TBD (Zustand vs React Query) |

---

## AWS Infrastructure

This is a hobby app with a fixed group of 5 users (4 players + 1 DM) who play once a week. Infrastructure is sized accordingly — no over-provisioning for scale that will never be reached.

| Layer | Service |
| --- | --- |
| Frontend | S3 + CloudFront |
| Auth | AWS Cognito |
| REST API | API Gateway + Lambda |
| Real-Time | AWS AppSync Events |
| Database | Aurora Serverless v2 (PostgreSQL + pgvector), min ACU 0 |
| AI | Lambda → Anthropic Claude API (Haiku + Sonnet); Amazon Bedrock Titan Embed Text v2 (embeddings) |
| Assets | S3 |
| IaC | AWS CDK (TypeScript) |

**Why no Redis/ElastiCache:** Combat state (turn order, active combatant, HP) is stored directly in Aurora and delivered to clients via AppSync. ElastiCache Serverless has a ~$90/month floor — unjustifiable for 5 concurrent users. Aurora with min ACU 0 handles the load trivially.

**Why Aurora Serverless v2 with min ACU 0:** The app is idle 6 days a week. Scale-to-zero means near-zero database cost between sessions. The ~5–10 second cold start on first connection is acceptable for a weekly session that ramps up gradually.

## Environments

Production only. No dev or staging environments.

| Environment | Database |
| --- | --- |
| Prod | Aurora Serverless v2 (min ACU 0, max ACU 2) |

Local development uses a Docker Compose PostgreSQL container with pgvector installed.

## Data Model

### Core Tables

| Table | Description |
| --- | --- |
| `users` | Authenticated user accounts |
| `campaigns` | Campaign records |
| `campaign_members` | User ↔ campaign membership and roles |
| `characters` | Character profiles |
| `character_spells` | Spells known/prepared per character |
| `character_spell_slots` | Spell slot totals and remaining per character |
| `character_resources` | Class resources (rages, ki points, etc.) |
| `character_inventory` | Equipment and items per character |
| `character_currency` | Currency per character |

### Campaign World

| Table | Description |
| --- | --- |
| `sessions` | Campaign sessions (start/end timestamps) |
| `scribe_entries` | Raw and parsed Campaign Scribe submissions |
| `dm_scribe_entries` | Raw and parsed DM Scribe submissions (DM only) |
| `pending_reviews` | Ambiguous scribe entries awaiting clarification |
| `session_events` | Parsed events derived from scribe entries |
| `dm_timeline_events` | DM-only planning notes and private events |
| `npcs` | NPC roster per campaign |
| `locations` | Location records per campaign |
| `quests` | Quest log entries |
| `quest_objectives` | Individual objectives per quest |
| `factions` | Faction records |
| `faction_standings` | Party standing with each faction |

### Combat

| Table | Description |
| --- | --- |
| `encounters` | Individual combat encounters |
| `encounter_combatants` | Characters and enemies in each encounter |
| `combatant_conditions` | Active conditions per combatant |
| `concentration_tracking` | Active concentration spells per combatant |
| `combat_events` | Damage, healing, kill events per encounter |
| `encounter_stats_summary` | Rolled-up stats per encounter (MVP, totals, etc.) |
| `alerts` | In-app notification records |

### Vector Store

All semantic search is served from two tables in the same Aurora instance. Entity tables do **not** have individual `embedding` columns — embeddings are centralized here.

| Table | Description |
| --- | --- |
| `campaign_embeddings` | Embeddings for all campaign entities (NPCs, locations, quests, factions, timeline events, session summaries, inventory snapshots). One `ivfflat` index on `(campaign_id, embedding)` serves all entity types. `is_dm_only` flag segregates DM content from player-visible content. |
| `srd_embeddings` | Embeddings for the bundled SRD 5.2 dataset (spells, classes, conditions, equipment, feats). Populated once at deploy time via CDK migration script. Never written at runtime. Serves the Rules Assistant semantic search. |

**`campaign_embeddings` key columns:** `id UUID PK`, `campaign_id UUID`, `entity_type ENUM('npc','location','quest','faction','timeline_event','session_summary','inventory_snapshot')`, `entity_id UUID`, `chunk_index INT`, `chunk_text TEXT`, `embedding vector(1024)`, `is_dm_only BOOLEAN DEFAULT FALSE`, `updated_at TIMESTAMP`.

**`srd_embeddings` key columns:** `id UUID PK`, `entity_type ENUM('spell','class','condition','equipment','feat')`, `slug VARCHAR`, `chunk_index INT`, `chunk_text TEXT`, `embedding vector(1024)`.

**Embedding provider:** Amazon Titan Embed Text v2 via Amazon Bedrock. Output dimension: 1024. This dimension is fixed at migration time and cannot change without dropping and rebuilding both tables.
