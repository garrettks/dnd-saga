# D&D Campaign Web App

A mobile-first, desktop-compatible Progressive Web App (PWA) for managing D&D 5e campaigns, with AI-powered rules assistant, campaign scribe, and real-time combat tracking for players and DMs.

---

## Running Locally

### Prerequisites

- [Node.js](https://nodejs.org/) v20+
- [Docker](https://www.docker.com/) (runs Postgres, Redis, and Ollama)

No API keys or cloud accounts are needed to run locally. Everything runs on your machine.

### First-time setup

```bash
# 1. Start Postgres, Redis, and Ollama
docker compose up -d

# 2. Install backend dependencies and copy env file
cd backend
npm install
cp .env.example .env

# 3. Install frontend dependencies and copy env file
cd ../frontend
npm install
cp .env.local.example .env.local
```

### AI setup — local (Ollama)

The local stack uses Ollama for both embeddings and the Rules Assistant chat. After `docker compose up -d`, pull both models (one-time):

```bash
# Embedding model (~670 MB) — used for SRD vector search
docker exec dnd-ollama-1 ollama pull mxbai-embed-large

# Chat model (~40 GB) — used for the Rules Assistant
docker exec dnd-ollama-1 ollama pull llama3.1:70b
```

> `llama3.1:70b` requires ~40 GB of free disk space and runs best on a machine with 32 GB RAM or more (M-series Mac recommended). If you have less RAM, substitute `llama3.1:8b` (~5 GB) and set `CHAT_MODEL=llama3.1:8b` in `backend/.env`.

Then seed the Rules Assistant's knowledge base (one-time, safe to re-run):

```bash
cd backend
npx tsx scripts/seed-srd.ts
```

This fetches all SRD entity types — spells, monsters, magic items, classes, races, backgrounds, conditions, feats, equipment, skills, rules, and more — from the dnd5eapi.co 2014 API and stores them as embeddings in the local database. It takes several minutes on first run.

### Running

Open two terminal tabs:

```bash
# Terminal 1 — backend (http://localhost:3001)
cd backend && npm run dev

# Terminal 2 — frontend (http://localhost:3000)
cd frontend && npm run dev
```

The backend binds to `0.0.0.0:3001` by default so it is reachable on your local network. The database and Redis persist data in named Docker volumes between restarts.

To reset everything:

```bash
docker compose down -v
docker compose up -d
# Re-run the SRD seed after a full reset
cd backend && npx tsx scripts/seed-srd.ts
```

### Solo dev mode (no login)

If you are the only user and do not want to deal with login screens, set in `backend/.env`:

```env
LOCAL_AUTH_BYPASS=true
```

Every request will be treated as the hardcoded dev user. No registration required.

### Opening to friends on your local network

For multi-user LAN play (e.g., players at the table on their phones):

1. Find your machine's LAN IP address:

   ```bash
   ipconfig getifaddr en0
   ```

2. Set a static local IP in **System Settings → Network → Details → TCP/IP → Configure IPv4: Manual** so the address doesn't change between sessions.

3. Make sure `backend/.env` has:

   ```env
   AUTH_PROVIDER=local
   LOCAL_AUTH_BYPASS=false
   JWT_SECRET=<any long random string>
   BIND_HOST=0.0.0.0
   ```

4. Set `NEXT_PUBLIC_API_URL` in `frontend/.env.local` to your LAN IP:

   ```env
   NEXT_PUBLIC_AUTH_PROVIDER=local
   NEXT_PUBLIC_REALTIME_PROVIDER=socket.io
   NEXT_PUBLIC_API_URL=http://<your-lan-ip>:3001/v1
   ```

5. Build and start both services in production mode (not dev servers — much snappier):

   ```bash
   # Terminal 1
   cd backend && npm run build && npm start

   # Terminal 2
   cd frontend && npm run build && npm start
   ```

6. Players open `http://<your-lan-ip>:3000` in their browser and register an account.

> If friends get a blank page from the frontend, run it with `npx next start -H 0.0.0.0` to ensure it binds to all interfaces.

---

## AWS Deployment

### AI setup — AWS (Bedrock + Anthropic)

#### Embeddings (Amazon Bedrock Titan)

1. In the [AWS Bedrock console](https://console.aws.amazon.com/bedrock/), go to **Model access** and request access to **Amazon Titan Embed Text V2**.

2. Attach the following IAM policy to your Lambda execution role:

   ```json
   {
     "Effect": "Allow",
     "Action": ["bedrock:InvokeModel"],
     "Resource": "arn:aws:bedrock:*::foundation-model/amazon.titan-embed-text-v2:0"
   }
   ```

3. Set in your production environment (Lambda env vars / SSM):

   ```env
   EMBEDDING_PROVIDER=bedrock
   EMBEDDING_MODEL=amazon.titan-embed-text-v2:0
   EMBEDDING_DIMENSIONS=1024
   AWS_REGION=us-east-1
   ```

#### SRD ingestion — AWS

Run the seed script once against your production database (e.g., from a bastion host or a one-off ECS task):

```bash
DATABASE_URL=<prod-db-url> \
EMBEDDING_PROVIDER=bedrock \
EMBEDDING_MODEL=amazon.titan-embed-text-v2:0 \
AWS_REGION=us-east-1 \
npx tsx scripts/seed-srd.ts
```

The script upserts rows, so re-running after a ruleset update is safe.

#### Rules Assistant chat (Anthropic Claude)

Set in your Lambda environment:

```env
CHAT_PROVIDER=anthropic
CHAT_MODEL=claude-sonnet-4-6
ANTHROPIC_API_KEY=<your key>
```

#### Real-time events (AppSync)

1. Create an AppSync Events API in your AWS account.
2. Create a channel namespace named `default`.
3. Note the HTTP endpoint and API key.
4. Set in your Lambda environment:

   ```env
   REALTIME_PROVIDER=appsync
   APPSYNC_ENDPOINT=https://<id>.appsync-api.<region>.amazonaws.com
   APPSYNC_API_KEY=<key>
   ```

5. Set in your frontend build environment (Next.js):

   ```env
   NEXT_PUBLIC_REALTIME_PROVIDER=appsync
   NEXT_PUBLIC_APPSYNC_ENDPOINT=https://<id>.appsync-realtime-api.<region>.amazonaws.com
   NEXT_PUBLIC_APPSYNC_API_KEY=<key>
   ```

#### Auth (Cognito)

1. Create a Cognito User Pool with email sign-in and a post-confirmation Lambda trigger pointing at `POST /v1/auth/profile`.
2. Set in your Lambda environment:

   ```env
   AUTH_PROVIDER=cognito
   COGNITO_USER_POOL_ID=<pool-id>
   AWS_REGION=us-east-1
   ```

3. Set in your frontend build environment:

   ```env
   NEXT_PUBLIC_AUTH_PROVIDER=cognito
   NEXT_PUBLIC_USER_POOL_ID=<pool-id>
   NEXT_PUBLIC_USER_POOL_CLIENT_ID=<client-id>
   ```

---

## Environment variable reference

### Backend

| Variable | Local default | AWS value | Description |
| --- | --- | --- | --- |
| `DEPLOY_TARGET` | `local` | `aws` | Master switch |
| `AUTH_PROVIDER` | `local` | `cognito` | Auth mode |
| `JWT_SECRET` | *(set a secret)* | *(not used)* | HS256 signing secret for local tokens |
| `LOCAL_AUTH_BYPASS` | `false` | `false` | Skip auth entirely (solo dev only) |
| `REALTIME_PROVIDER` | `socket.io` | `appsync` | Real-time transport |
| `EMBEDDING_PROVIDER` | `ollama` | `bedrock` | Embedding backend |
| `EMBEDDING_MODEL` | `mxbai-embed-large` | `amazon.titan-embed-text-v2:0` | Embedding model name |
| `EMBEDDING_DIMENSIONS` | `1024` | `1024` | Vector dimensions |
| `CHAT_PROVIDER` | `ollama` | `anthropic` | Chat/assistant backend |
| `CHAT_MODEL` | `llama3.1:70b` | `claude-sonnet-4-6` | Chat model name |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | *(not used)* | Ollama server URL |
| `ANTHROPIC_API_KEY` | *(not needed locally)* | *(required)* | Claude API key |
| `BIND_HOST` | `0.0.0.0` | *(not applicable)* | Network interface to bind |
| `DATABASE_URL` | `postgresql://dnd:dnd@localhost:5432/dnd_saga` | RDS connection string | Postgres connection |

### Frontend

| Variable | Local default | AWS value | Description |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_AUTH_PROVIDER` | `local` | `cognito` | Auth mode |
| `NEXT_PUBLIC_REALTIME_PROVIDER` | `socket.io` | `appsync` | Real-time transport |
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001/v1` | API Gateway URL | Backend base URL |

---

## Local / AWS parity smoke tests

Use this checklist after major changes to verify both deployment targets behave the same at the feature level.

### Local target (`DEPLOY_TARGET=local`)

- [ ] Register two users from separate browsers/devices.
- [ ] Create a campaign, join with invite code, and confirm both clients load the same member roster.
- [ ] Start a session and verify mode/status updates appear for all connected clients.
- [ ] Start a combat encounter and verify turn advancement + HP updates sync in real time (socket.io).
- [ ] Open Timeline, switch between Timeline/NPCs/Locations/Quests/Factions, then return to active play in one tap.
- [ ] Save an enemy in Settings > Enemy Roster, then add it from Start Encounter.
- [ ] Mark campaign complete, confirm complete-state panel appears, then reopen.
- [ ] Submit scribe entries and end session; confirm summary is eventually available.
- [ ] Ask Rules Assistant and confirm JSON response renders in UI.

### AWS target (`DEPLOY_TARGET=aws`)

- [ ] Sign in with Cognito and confirm `GET /v1/auth/me` resolves to the correct user.
- [ ] Verify real-time campaign/combat updates propagate through AppSync.
- [ ] Verify rules assistant calls succeed with Bedrock/Anthropic configuration.
- [ ] End a session and confirm summary-ready invalidation updates clients.
- [ ] Verify campaign complete/reopen flow works and status persists across reloads.

### Expected parity outcomes

- Navigation shell and mode indicators behave consistently in local and AWS.
- Campaign data semantics (modes, encounters, sessions, timeline, stats, settings) are identical.
- Differences are provider-only (auth, real-time transport, AI/storage backends), not UX-level.

---

## Table of Contents

### Product Requirements

- [PRD Overview](docs/prd/00-overview.md)
- [FR-51–56: Platform & UI Requirements](docs/prd/01-platform-ui.md)
- [FR-31–34: User Accounts & Campaign Setup](docs/prd/02-user-accounts.md)
- [FR-01–05: D&D Beyond Character Sync](docs/prd/03-ddb-sync.md)
- [FR-12–16: 5.5e Rules Engine](docs/prd/04-rules-engine.md)
- [FR-35–38: App Modes](docs/prd/05-app-modes.md)
- [FR-06–11, FR-74–75: AI Campaign Scribe](docs/prd/06-ai-scribe.md)
- [FR-39–44: Combat Mode](docs/prd/07-combat-mode.md)
- [FR-45–47: Dice Prompts](docs/prd/08-dice-prompts.md)
- [FR-17–24: DM Combat Stats View](docs/prd/09-dm-combat-stats.md)
- [FR-25–30: Player Ability & Rules Reference](docs/prd/10-player-ability-rules.md)
- [FR-48–50: Notifications & Alerts](docs/prd/11-notifications.md)
- [NFR-01–23: Non-Functional Requirements](docs/prd/12-non-functional.md)
- [Frontend Architecture — Locked Decisions](docs/prd/13-frontend-architecture.md)
- [FR-57–68, FR-76–77: AI Scribe Engine](docs/prd/14-ai-scribe-engine.md)
- [FR-69–73: AI Rules Assistant Engine](docs/prd/15-ai-rules-assistant.md)

### Architecture

- [Architecture & Data Model](docs/ARCHITECTURE.md)
