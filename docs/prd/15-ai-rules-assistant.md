# AI Rules Assistant Engine

Requirements covering the implementation of the AI-powered rules Q&A feature (FR-30): orchestration architecture, context assembly, model choice, prompt constraints, and rate limiting (FR-69 through FR-73).

---

## FR-69 — Architecture

- The Rules Assistant runs as a **synchronous** Lambda invoked by `POST /rules/assistant` — unlike the Scribe (async), it returns its answer directly in the HTTP response with no AppSync events
- Uses **Claude Sonnet** — the complexity of rules Q&A (nuanced interactions, citation accuracy, character-specific calculations) warrants the higher-capability model over Haiku
- The Lambda is entirely separate from the Scribe Lambda and has **no write access** to any campaign data
- SRD data is retrieved by the Lambda itself before calling Claude — the AI never calls external APIs directly

## FR-70 — Context Assembly

Each call is assembled from up to three layers:

1. **Fixed context (cached):** System prompt defining role and constraints
2. **SRD context (per-question):** Before invoking Claude, the Lambda performs semantic search against the `srd_embeddings` table using the question text as the query (Amazon Titan Embed Text v2, same model as campaign embeddings). The top 5 results are injected as reference material. If the question explicitly names a specific rules entity (spell, condition, class, feat, or equipment item), the Lambda also fetches that entity's full detail endpoint (`GET /rules/spells/:slug`, etc.) and injects it in full. **Total SRD context is capped at 3,000 tokens** — semantic results are injected first; named-entity detail responses are truncated to fit within the remaining budget. A question naming multiple entities (e.g., "compare Fireball, Ice Storm, and Cone of Cold") fetches all named entity details but the 3,000-token cap still applies.
3. **Character context (optional):** If `characterId` is provided, the Lambda loads the character sheet and injects relevant fields — class, level, ability scores, spell list, features, saving throw proficiencies — so answers can be personalized (e.g., "your Concentration save DC is 14 because your CON modifier is +3 and you're proficient in CON saves")

Campaign history and session state are **not** included — the Rules Assistant is stateless and session-independent.

## FR-71 — Prompt Caching

- The system prompt is submitted with prompt caching enabled
- SRD context and character context are not cached (they vary per question)

## FR-72 — System Prompt Constraints

- **Citation required:** Every rule claim must cite the source (e.g., "Per the 2024 SRD, Concentration rules state…"). Answers with no citable basis must say so explicitly
- **No invention:** If the 2024 SRD does not cover a rules question, the assistant says so rather than speculating. It does not extrapolate homebrew interpretations
- **Character-specific answers:** When character data is available, the assistant uses actual values — not generic descriptions
- **Read-only:** The assistant has no tools and writes nothing. It never references the Scribe or suggests recording anything
- **Scope:** Rules questions only. If the user asks about campaign history, NPC details, or anything outside rules, the assistant redirects them to the appropriate panel

## FR-73 — Rate Limiting

- Maximum 20 Rules Assistant queries per user per session to prevent abuse
- Output capped at 600 tokens — sufficient for a complete rules answer with citation
- Queries exceeding the limit return `429` with message: "You've reached the rules lookup limit for this session"

---

## FR-79 Engine — Character AI Advisor

The Character Advisor (FR-79) shares the synchronous Lambda pattern of the Rules Assistant — it returns answers directly in the HTTP response with no AppSync events. It is a separate Lambda with a wider context scope and stateful conversation history.

**Endpoint:** `POST /characters/:characterId/advisor`

**Request body:** `{ message: string, conversationHistory: ConversationTurn[] }` — the client maintains the session-scoped conversation history and sends it with each request. The server does not persist conversation history; the client is the source of truth for the turn list.

**Conversation history truncation:** The server enforces a maximum of 15 prior turns (user + assistant pairs). If `conversationHistory` contains more than 15 turns, the server silently truncates to the most recent 15 before constructing the prompt. At 800 tokens per assistant turn, 15 turns is approximately 12,000–14,000 tokens of history, which keeps total prompt cost predictable across long sessions.

**Context assembly:**

1. **Fixed context (cached):** System prompt defining role and constraints; character sheet (class, level, ability scores, HP, features, spell list, inventory, currency)
2. **Campaign context (per-query):** Semantic search against the campaign's vector store using the submitted message as query — retrieves relevant timeline events, NPCs, locations, and quests visible to players (DM notes excluded). Top-5 results injected
3. **Conversation history:** Prior turns from the client-supplied `conversationHistory` array, appended after cached context (not cached)
4. **Current message:** The player's question

**Model:** Claude Haiku — the Advisor handles straightforward character lookups and campaign recall; the lower-latency model is appropriate here. Escalate to Sonnet if answer quality proves insufficient during testing.

**System prompt constraints:**

- **Identity:** The Advisor presents as a knowledgeable companion familiar with the character and their adventures — not as a rules referee or record-keeper
- **Grounding:** All campaign facts must come from retrieved context. If the campaign record doesn't support an answer, say so: "I don't have that recorded from your adventures."
- **No invention:** The Advisor does not invent campaign history, NPC motives, or loot not in the character record
- **Read-only:** No tools. The Advisor writes nothing
- **Scope enforcement:** If asked about another character's private notes or DM-only information, the Advisor declines: "That's not something I have access to."
- **Tone:** Collaborative and slightly narrative — appropriate for a fantasy game context. Concise; no unnecessary preamble

**Rate limiting:** 20 queries per player per session (independent counter from the Rules Assistant). Returns `429` with "You've reached your Advisor limit for this session" when exceeded.

**Output cap:** 800 tokens.
