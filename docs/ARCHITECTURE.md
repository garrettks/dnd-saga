# Architecture & Data Model

AWS infrastructure, environment configurations, and the full relational data model for the D&D Campaign Web App.

---

## Frontend Stack

| Concern | Decision |
|---|---|
| Framework | Next.js (latest stable), `output: 'export'` — static site deployed to S3 + CloudFront as a PWA |
| UI Components | shadcn/ui — required default for all UI; custom components only when no shadcn primitive exists |
| Styling | Tailwind CSS — utility-first, co-located with components |
| Animation | Framer Motion (component transitions) + Tailwind `animate-*` (micro-interactions) |
| Color Mode | Dark mode only — theme via CSS variables in Tailwind config |
| Icons | Lucide React |
| State Management | TBD (Zustand vs React Query) |

---

## AWS Infrastructure

| Layer | Service |
|---|---|
| Frontend | S3 + CloudFront |
| Auth | AWS Cognito |
| REST API | API Gateway + Lambda |
| Real-Time | AWS AppSync Events |
| Database | Aurora Serverless v2 (PostgreSQL) |
| Combat State | ElastiCache Serverless (Redis) |
| AI | Lambda → Anthropic Claude API |
| Assets | S3 |
| IaC | AWS CDK (TypeScript) |

## Environments

| Environment | Database | Cache |
|---|---|---|
| Dev | Aurora Serverless v2 (min ACU 0) | Single-node Redis |
| Staging | Aurora Serverless v2 | Single-node Redis |
| Prod | Aurora Serverless v2 | Serverless Redis |

## Data Model

### Core Tables

| Table | Description |
|---|---|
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
|---|---|
| `sessions` | Campaign sessions (start/end timestamps) |
| `scribe_entries` | Raw and parsed AI Scribe submissions |
| `pending_reviews` | Ambiguous scribe entries awaiting clarification |
| `session_events` | Parsed events derived from scribe entries |
| `npcs` | NPC roster per campaign |
| `locations` | Location records per campaign |
| `quests` | Quest log entries |
| `quest_objectives` | Individual objectives per quest |
| `factions` | Faction records |
| `faction_standings` | Party standing with each faction |

### Combat

| Table | Description |
|---|---|
| `encounters` | Individual combat encounters |
| `encounter_combatants` | Characters and enemies in each encounter |
| `combatant_conditions` | Active conditions per combatant |
| `concentration_tracking` | Active concentration spells per combatant |
| `combat_events` | Damage, healing, kill events per encounter |
| `encounter_stats_summary` | Rolled-up stats per encounter (MVP, totals, etc.) |
| `alerts` | In-app notification records |
