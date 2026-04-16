# User Accounts & Campaign Setup

Requirements covering authentication, campaign creation, membership management, and the DM role (FR-31 through FR-34).

---

## FR-31 — Authentication

- Users sign up and log in with email/password or Google/Apple OAuth (via AWS Cognito)
- Single account can belong to multiple campaigns
- Password reset supported via email
- Sessions persist across app restarts until explicit logout

## FR-32 — Campaign Creation

- Any authenticated user can create a campaign
- Creator is automatically assigned the DM role
- DM provides campaign name and optional description
- Each campaign has a unique shareable invite link/code
- DM can revoke and regenerate the invite link at any time

## FR-33 — Campaign Membership

- Players join via invite code or link
- On joining, a player links one character to the campaign (DDB sync or manual)
- A player can be in multiple campaigns with different characters
- DM can remove a player from the campaign
- Campaign roster displays all members and their roles

**Join + Character Link Flow:**

1. Player taps "Join Campaign" from the campaign list screen and enters the invite code
2. On success, the app immediately opens a "Link Your Character" wizard — the player cannot enter the campaign without a linked character
3. Wizard prompts the player to enter their D&D Beyond character URL or share ID; app calls `POST /characters` with the DDB ID, then `POST /characters/:id/sync`; on success shows a summary of synced data (name, class, level, HP, AC) for confirmation before saving
4. After the character is linked, the player lands on the campaign home screen
5. If the player exits the wizard without completing it, they remain in the campaign but are shown a persistent "Finish setting up your character" banner until they do

## FR-34 — DM Role

- Exactly one DM per campaign
- DM role can be transferred to another member
- DM has exclusive access to: DM View, Combat Stats, enemy HP tracking, DM-only location notes, and mode transitions

## FR-35b — Campaign Complete State

A campaign can be explicitly marked as complete by the DM. This is distinct from simply going inactive — it signals the story is finished and generates a permanent campaign summary.

**Marking complete:**

1. DM navigates to Campaign Settings → "Mark Campaign as Complete"
2. A confirmation dialog explains: "This marks the campaign as finished. All members retain full read access. You can reopen it later if needed."
3. On confirm, app calls `PATCH /campaigns/:id` with `{ status: "complete" }`
4. Server triggers async AI Campaign Summary generation — same mechanism as session summaries but scoped to all sessions; the AI synthesizes the full campaign arc from all session summaries and timeline events
5. `campaign.completed` fires to all members; a non-blocking banner appears: "[Campaign Name] has been completed. Thank you for adventuring!"
6. The campaign card on all members' campaign list shows a "Complete" badge

**Completed campaign behavior:**

- All members retain full read access: timeline, NPCs, locations, quests, faction standings, session summaries, combat history
- No new sessions can be started; the Scribe, dice prompts, and mode transitions are all disabled
- The campaign summary is accessible from the campaign home screen with a "Campaign Summary" section
- The DM can still edit NPC/location/quest records directly (for corrections), but cannot start sessions or encounters

**Campaign Summary display:**

- Visible to all members from the campaign home screen
- Displayed as an expandable panel at the top of the campaign home, above the session list
- While generating, shows a "Summarizing campaign…" indicator; updates without reload when `campaign.summary_ready` fires

**Reopening a completed campaign:**

1. DM navigates to Campaign Settings → "Reopen Campaign"
2. Confirmation dialog: "Reopen [Campaign Name]? This re-enables sessions and all campaign features."
3. On confirm, app calls `PATCH /campaigns/:id` with `{ status: "active" }`; all features re-enable
4. The campaign summary is retained and marked "(Pre-reopen summary)" to distinguish it from any future summary

---

**DM Role Transfer Flow:**

1. DM opens Campaign Settings → Members panel
2. Each non-DM member row has a "Transfer DM Role" button (visible only to the current DM)
3. Tapping opens a confirmation dialog: "Transfer DM role to [member name]? You will become a player and lose DM access immediately."
4. On confirm, app calls `PATCH /campaigns/:id/members/:userId/role` with `{ role: "dm" }`
5. The former DM's session immediately loses DM-only UI panels without requiring a reload; the new DM receives an `alert.new` notification
6. The transfer cannot be undone without the new DM's cooperation — the confirmation dialog makes this clear
