# Platform & UI Requirements

Requirements covering the PWA foundation, responsive layout, input handling, real-time sync, offline behavior, and desktop DM layout (FR-51 through FR-56).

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
