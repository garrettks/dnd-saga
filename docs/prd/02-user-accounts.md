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

## FR-34 — DM Role

- Exactly one DM per campaign
- DM role can be transferred to another member
- DM has exclusive access to: DM View, Combat Stats, enemy HP tracking, DM-only location notes, and mode transitions
