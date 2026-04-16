# Platform & UI Requirements

Requirements covering the PWA foundation, responsive layout, input handling, real-time sync, offline behavior, desktop DM layout, and app navigation structure (FR-51 through FR-56, FR-92 through FR-93).

---

## FR-51 — Web App

- The app is a browser-based PWA — no native iOS or Android app required
- Must be installable as a PWA so players can add it to their home screen on mobile
- All features must work in modern browsers: Chrome, Firefox, Safari, and Edge

## FR-52 — Responsive Layout

- Designed mobile-first with a layout that scales cleanly to desktop
- Breakpoints: Mobile (< 768px), Tablet (768px–1199px), Desktop (1200px+)
- All functionality accessible at every breakpoint

## FR-53 — Touch & Pointer Input

- All interactive elements usable with both touch and mouse + keyboard
- Minimum touch target size of 44x44px
- Hover states provided for desktop users
- Modals/drawers dismissible with Escape key (desktop) or swipe down (mobile)

## FR-54 — Real-Time Sync

- Real-time state delivered via WebSockets (AWS AppSync Events)
- All connected browsers reflect state changes within 2 seconds without page refresh
- App attempts automatic reconnect on dropped connection with a "Reconnecting…" indicator
- Full state sync delivered on reconnect

## FR-55 — Offline Behavior

- SRD rules data available offline via PWA caching
- Character sheet data readable offline from local cache
- Real-time features display "You're offline" notice and disable until reconnected
- No data loss on brief disconnection — actions queue and sync on reconnect

## FR-56 — Desktop DM Layout

- DM View uses multi-panel layout on desktop (left: turn order, center: enemy HP, right: combat stats)
- Scribe input accessible from a persistent bottom bar
- Panel widths resizable via drag handle

---

## FR-92 — App Navigation Structure

### New user landing

After sign-up or login with no campaigns, the user lands on an empty Campaign List screen with two prominent CTAs: **"Create Campaign"** and **"Join Campaign"**. These remain as floating action buttons on the Campaign List for returning users with existing campaigns.

### Campaign List

- Shows all campaigns the user belongs to, sorted by most recent activity
- Each card shows: campaign name, DM name, member count, current status badge (Active Session / No Active Session / Complete)
- Tapping a card enters the campaign

### Player navigation (within a campaign)

The player home screen is activity-mode driven. A mode selector at the top allows the player to switch between three views:

**Adventuring / Interacting** — shown during Exploration mode. Displays:

- Usable spells and abilities (filtered to non-combat context)
- Inventory quick-view
- Currency balances
- AI Character Advisor access (FR-79)
- Campaign Scribe history panel (read-only unless Scribe Keeper)

**Combat** — activates automatically when the DM starts a combat encounter. Displays:

- Turn order tracker with active combatant highlighted
- HP bar for own character (and all player characters)
- Attack dice prompt (when it is the player's turn)
- Active conditions on own character
- Death save tracker (when applicable)
- End Turn button (when active)

The mode selector collapses while a combat encounter is active — the player cannot manually switch away from the Combat view until the encounter ends.

**Always-accessible tabs** (bottom nav on mobile, sidebar on desktop):

| Tab | Contents |
| --- | --- |
| Character | Full character sheet — stats, proficiencies, background, class features |
| Spells | My Spells panel: spell slots, prepared spells, cast action (FR-28) |
| Inventory | Personal inventory and currency (FR-84, FR-85) |
| Timeline | Campaign timeline, NPC roster, locations, quests, factions (FR-80–83) |

### DM navigation (within a campaign)

The DM home screen is a dashboard-style layout organized into persistent panels:

**Encounter Panel** — "Start Encounter" CTA when idle; becomes the full combat control panel (turn order, enemy HP tracker, conditions, round counter) during an active encounter.

**Party Overview** — quick-view cards for each player character showing name, HP bar, AC, active conditions, and spell slots remaining. Tapping a card expands a full read-only character view.

**NPC / Character Personas** — panel for managing NPC entries and the enemy roster. DM can tap any NPC to view their DM notes and add them to the current encounter. New NPCs and custom enemies are created from here.

**DM Scribe** — persistent panel at the bottom of the DM home; toggles between Record and Query modes (FR-74, FR-78).

**Always-accessible tabs** (DM):

| Tab | Contents |
| --- | --- |
| Sessions | Session history list, session stats, Start / End Session controls |
| Stats | Combat Stats panel and campaign rollup charts (FR-23) |
| Timeline | Same campaign timeline view as players |
| Settings | Campaign Settings: members, invite link, enemy roster, Scribe log, danger zone |

---

## FR-93 — Campaign Home Inactive State

When no session is active, the campaign home displays:

- Campaign name and description
- Member roster with role badges
- Session history list (most recent first), each row showing session name, date, and summary badge
- Campaign Summary panel if the campaign is marked Complete (FR-35b)
- **DM only:** "Start Session" button prominently displayed; "Start Encounter" is disabled until a session is active
