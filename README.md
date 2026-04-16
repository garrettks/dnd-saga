# D&D Campaign Web App

A mobile-first, desktop-compatible Progressive Web App (PWA) for managing D&D 5.5e campaigns, with D&D Beyond integration, AI-powered campaign scribe, and real-time combat tracking for players and DMs.

---

## Running Locally

### Prerequisites

- [Node.js](https://nodejs.org/) v20+
- [Docker](https://www.docker.com/) (runs Postgres, Redis, and Ollama)
- An [Anthropic API key](https://console.anthropic.com/) (for the AI Scribe and Rules Assistant)

### First-time setup

```bash
# 1. Start Postgres, Redis, and Ollama
docker compose up -d

# 2. Install backend dependencies and copy env file
cd backend
npm install
cp .env.example .env
# Open .env and set ANTHROPIC_API_KEY=<your key>

# 3. Install frontend dependencies and copy env file
cd ../frontend
npm install
cp .env.local.example .env.local
```

The `.env.example` ships with `DEPLOY_TARGET=local`, `AUTH_PROVIDER=local`, and `REALTIME_PROVIDER=socket.io`. No AWS account is needed to run locally.

### AI setup — local (Ollama)

The local stack uses Ollama for generating embeddings. After `docker compose up -d`, pull the embedding model (one-time, ~670 MB):

```bash
docker exec dnd-ollama-1 ollama pull mxbai-embed-large
```

Then run the SRD seed to populate the Rules Assistant's knowledge base (one-time, safe to re-run):

```bash
cd backend
npx ts-node scripts/seed-srd.ts
```

This fetches all spells, conditions, feats, equipment, and classes from the 2024 SRD API and stores them as embeddings in the local database. It takes a few minutes on first run.

### Running

Open two terminal tabs:

```bash
# Terminal 1 — backend (http://localhost:3001)
cd backend && npm run dev

# Terminal 2 — frontend (http://localhost:3000)
cd frontend && npm run dev
```

The backend binds to `0.0.0.0:3001` by default so it is reachable on your local network. The database and Redis persist data in named Docker volumes between restarts. To reset everything:

```bash
docker compose down -v
docker compose up -d
# Re-run the SRD seed after a full reset
cd backend && npx ts-node scripts/seed-srd.ts
```

### Solo dev mode (no login)

If you are the only user and do not want to deal with login screens, set in `backend/.env`:

```env
LOCAL_AUTH_BYPASS=true
```

Every request will be treated as the hardcoded dev user. No registration required.

### Opening to friends on your local network

For multi-user LAN play:

1. Make sure `backend/.env` has:

   ```env
   AUTH_PROVIDER=local
   LOCAL_AUTH_BYPASS=false
   JWT_SECRET=<any long random string>
   BIND_HOST=0.0.0.0
   ```

2. Find your machine's LAN IP address:

   ```bash
   # macOS
   ipconfig getifaddr en0
   ```

3. Set `NEXT_PUBLIC_API_URL` in `frontend/.env.local` to your LAN IP:

   ```env
   NEXT_PUBLIC_AUTH_PROVIDER=local
   NEXT_PUBLIC_REALTIME_PROVIDER=socket.io
   NEXT_PUBLIC_API_URL=http://<your-lan-ip>:3001/v1
   ```

4. Restart both dev servers. Friends open `http://<your-lan-ip>:3000` in their browser and register an account.

> The frontend Next.js dev server also needs to be reachable. If friends get a blank page, start it with `npx next dev -H 0.0.0.0` instead of `npm run dev`.

---

## AWS Deployment

### AI setup — AWS (Bedrock + AppSync)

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
npx ts-node scripts/seed-srd.ts
```

The script upserts rows, so re-running after a ruleset update is safe.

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

#### Anthropic API key

The Claude API is called directly from the Scribe and Rules Assistant Lambdas regardless of deploy target. Set `ANTHROPIC_API_KEY` in your Lambda environment.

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
| `EMBEDDING_MODEL` | `mxbai-embed-large` | `amazon.titan-embed-text-v2:0` | Model name |
| `EMBEDDING_DIMENSIONS` | `1024` | `1024` | Vector dimensions |
| `OLLAMA_BASE_URL` | `http://localhost:11434` | *(not used)* | Ollama server URL |
| `BIND_HOST` | `0.0.0.0` | *(not applicable)* | Network interface to bind |
| `ANTHROPIC_API_KEY` | *(required)* | *(required)* | Claude API key |
| `DATABASE_URL` | `postgresql://dnd:dnd@localhost:5432/dnd_saga` | RDS connection string | Postgres connection |

### Frontend

| Variable | Local default | AWS value | Description |
| --- | --- | --- | --- |
| `NEXT_PUBLIC_AUTH_PROVIDER` | `local` | `cognito` | Auth mode |
| `NEXT_PUBLIC_REALTIME_PROVIDER` | `socket.io` | `appsync` | Real-time transport |
| `NEXT_PUBLIC_API_URL` | `http://localhost:3001/v1` | API Gateway URL | Backend base URL |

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
