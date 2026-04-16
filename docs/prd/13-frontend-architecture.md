# Frontend Architecture — Locked Decisions

Decisions in this document are finalized. They inform all frontend implementation work and should be treated as constraints, not suggestions.

---

## Framework

**Next.js (latest stable)** with `output: 'export'` (static export mode).

The app is deployed as a static site to S3 + CloudFront and served as a PWA. No server-side rendering or Next.js server runtime is used. All data fetching is client-side.

---

## UI Component Library

**shadcn/ui** is the default component library for all UI work.

Every UI element must first be satisfied by a shadcn/ui primitive. Custom one-off components are only acceptable when no shadcn primitive exists or can be composed to meet the requirement. This is a hard rule — always reach for the library component before writing anything from scratch.

---

## Styling

**Tailwind CSS** — utility-first, co-located with components.

No separate CSS files for component styling. Class names live alongside JSX. The Tailwind config is the single source of truth for the design token system (colors, spacing, radius, typography scale).

---

## Animation

Two-tier animation strategy:

- **Framer Motion** for React component transitions: enter/exit animations, layout animations, and sequenced state changes.
- **Tailwind `animate-*` / custom CSS keyframes** for micro-interactions that don't require JS orchestration.

**Philosophy: purposeful motion only.** Animation must serve a functional purpose — communicating state change, guiding attention, or providing tactile feedback. No decorative motion.

Appropriate use cases:

- Active turn card pulse during combat
- HP bar fill transition on damage or healing
- Dice prompt slide-in modal
- Death save checkbox flicker
- Turn order reorder animation

---

## Color Mode

**Dark mode only.** No light mode toggle is required or planned.

The color theme is defined via CSS variables in the Tailwind config. All component styling must assume a dark background.

---

## Design Aesthetic

Playful and whimsical — but never cluttered.

The UI should feel like it belongs in the world it serves: a little warmth, a little magic, but built for a player who needs to act fast mid-combat. Atmosphere without noise.

### Guiding Principles

**Backgrounds:** Warm dark — deep slate or near-black with warm undertones. Not pure `#000`. The darkness should feel like candlelight, not a void.

**Accent palette:** One primary accent (deep crimson or similar) and one highlight (gold/amber). These carry meaning — use them sparingly so they land.

**Corners:** Generous, consistent border-radius throughout. Nothing sharp.

**Icons:** Lucide React — clean, consistent weight. No mixing icon sets.

**Typography:**

- One display font for headings — fantasy-adjacent but fully legible at small sizes.
- One clean sans-serif for body text and UI labels.

**Whitespace is the decoration.** No heavy gradients. No decorative borders on every surface. Surfaces breathe.

---

## State Management

Two libraries used together — they solve different problems and are complementary:

**Zustand** manages global client state that is not derived from server data:

- Current user identity and session
- Campaign mode (`exploration` / `combat` / `rest`)
- Active encounter ID and round/turn pointer
- AppSync connection status and reconnect state
- UI state that must survive component unmounts (open panels, active dice prompt)

**React Query** manages all server data fetching and caching:

- Character sheets, NPCs, quests, factions, locations, inventory
- Session and encounter history
- Rules search results
- Cache invalidation triggered by AppSync events — when a `world.npc_updated` event arrives, React Query's cache for the NPC list is invalidated and refetched automatically

**Pattern:** AppSync event handlers (running in a Zustand slice) call `queryClient.invalidateQueries(...)` to keep server cache in sync with real-time updates. Zustand is the bridge between the WebSocket layer and React Query.

---

## Icons

**Lucide React.** The only icon library used in this project.
