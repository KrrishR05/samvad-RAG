# SAMVAD-RAG — Implemented Architecture

> **Documentation Rule:** This document reflects **what is actually implemented in the codebase today**, separating active runtime paths from optional integrations and future upgrades.

---

## 1. Current Implemented Architecture

SAMVAD-RAG runs as a modular FastAPI + PostgreSQL/SQLite + Next.js App Router application featuring multi-format ingestion, hybrid retrieval (BM25 + in-memory NumPy dense cosine), optional Gemini/BYOK generation, Sarvam AI Indic voice (STT/TTS), authentication, free-tier usage limiting, shareable sessions, and live telemetry.

```text
[Next.js 16 App Router Frontend]
  ├── /               (Workspace: Sidebar, user-scoped sessions, Voice/Text Composer, Citations, Mobile-friendly Inspector)
  ├── /documents      (Knowledge Base: multi-format upload, chunk config, duplicate detection, tenant-scoped CRUD)
  ├── /architecture   (Pipeline Explorer: live capability audit & health probe)
  ├── /analytics      (Telemetry: P50/P70/P100 latency stats & recent traces)
  ├── /settings       (Preferences, Account/Password/Danger Zone, Pro Waitlist, BYOK Verification)
  ├── /share/[id]     (Read-only shareable session viewer)
  ├── /privacy        (Privacy Policy)
  ├── /terms          (Terms & Conditions, copyright & grievance contact)
  └── /_not-found     (Custom 404 page)
          │
          │ HTTP JSON / Multipart / SSE (Auth Bearer, optional BYOK headers)
          ▼
[FastAPI Backend — backend/app/main.py & pipeline/runtime.py]
  ├── HTTPSRedirectMiddleware (production only, proxy-aware), SecurityHeadersMiddleware, RateLimiterMiddleware, ApiKeyMiddleware
  ├── GET    /health                        ──▶ Service health & DB mode
  ├── GET    /api/v1/pipeline/status        ──▶ User-scoped index counts & active LLM/STT readiness
  ├── POST   /api/v1/documents              ──▶ Load -> Normalize -> SHA-256 Dedup -> Chunk -> DB + Reindex
  ├── GET    /api/v1/documents              ──▶ List authenticated user's documents
  ├── GET    /api/v1/documents/{id}/chunks  ──▶ Inspect tenant-scoped chunks
  ├── DELETE /api/v1/documents/{id}         ──▶ Cascade delete + rebuild Lexical & Dense indexes
  ├── POST   /api/v1/query                  ──▶ PipelineOrchestrator.run_text_query()
  ├── POST   /api/v1/query/stream           ──▶ SSE stage-by-stage streaming query
  ├── POST   /api/v1/voice/query            ──▶ Validated audio -> Sarvam/ElevenLabs/Gemini STT -> RAG
  ├── POST   /api/v1/voice/speak            ──▶ Parallelized & LRU-cached Sarvam Bulbul v3 TTS
  ├── POST   /api/v1/byok/verify            ──▶ Live verification of user-supplied LLM API key
  ├── POST   /api/v1/auth/*                 ──▶ Signup, login, Google OAuth, profile, password, delete account, waitlist & unsubscribe
  ├── POST   /api/v1/share                  ──▶ Create/retrieve shareable read-only sessions
  └── GET    /api/v1/analytics/*            ──▶ Summary, latency percentiles, recent records
```

### Active Runtime Pipeline (`PipelineOrchestrator`)
1. **Input Guard (`InputGuard`):** Rejects prompt-injection attempts and malformed queries before retrieval.
2. **Query Analysis & Speech Normalization:** NFC Unicode normalization, deterministic Indic script detection (`query_analyzer.py`), filler/stutter cleanup for STT transcripts (`speech/normalizer.py`), and `standard` vs `deep` intensity detection.
3. **Adaptive Routing (`AdaptiveRouter`):** Dynamically selects `lexical`, `dense`, or `hybrid` when the user does not pin a strategy.
4. **Retrieval (Tenant-Scoped + Cached):**
   - `LexicalRetriever` — Okapi BM25 preserving Indic matras.
   - `DenseRetriever` — L2-normalized cosine similarity computed **in memory with NumPy** (`.npz` disk cache; `LocalTfidfSVDProvider` 128d default or `OpenAICompatibleEmbeddingProvider`).
   - `HybridRetriever` — Weighted Reciprocal Rank Fusion (RRF).
   - `RetrievalCache` — Thread-safe TTL-bounded LRU cache invalidated on index updates.
5. **Reranking (`backend/app/retrieval/reranker.py`):**
   - Default: `LexicalAlignmentReranker` (term coverage, bigram proximity, early-position bonus, length normalization). `CrossEncoderReranker` is a backward-compatible alias subclass.
   - Optional: `GeminiReranker` when `RERANKER_PROVIDER=gemini` and `LLM_API_KEY` is configured (falls back to lexical on error/timeout).
6. **Context Building (`context_builder.py`):** Jaccard deduplication and extractive salience-based `ContextCompressor`.
7. **Pre-Generation Guardrails (`RelevanceGuard`, `ConfidenceGuard`):** **Fail closed** — return `status: "abstained"` when retrieved evidence is weak.
8. **Generation (`generation/generator.py`):** `GeminiGenerator` or `OpenAICompatibleGenerator` (OpenAI, Groq, OpenRouter, Ollama, or custom BYOK URL) with delimited `<evidence>` blocks and `[1]`, `[2]` citation parsing.
9. **Post-Generation Guardrail (`GroundingGuard`):** Verifies inline citations and substantive overlap; marks `grounded: false` when grounding fails while still returning the generated response (`status: "completed"`).
10. **Voice Synthesis & Telemetry:** Parallelized, cached Sarvam Bulbul v3 TTS (`speech/tts.py`) and latency recording into `MetricsStore` (in-memory + DB-backed analytics table).

---

## 2. Database & Multi-Tenant Isolation

- **Unified DB Manager (`backend/app/db/connection.py`):** Supports **PostgreSQL** (Supabase / pooled `psycopg2.pool.ThreadedConnectionPool`) when `DATABASE_URL` is configured, and falls back seamlessly to local **SQLite** (WAL mode) when unset.
- **Tables (`backend/app/db/schema.py`):** `documents`, `chunks`, `users`, `sessions`, `pro_waitlist`, `analytics_records`, `shared_sessions`.
- **Actual Tenant Isolation:** Enforced at the **application layer** by scoping document, chunk, retrieval, and pipeline-status queries by `user_id` resolved from Bearer session tokens (`X-User-ID` spoofing of non-guest IDs is blocked in `production`).
- **PostgreSQL RLS Note:** `schema.py` enables `ROW LEVEL SECURITY` on all public tables, blocking direct Supabase PostgREST `anon`/`authenticated` access. However, no `CREATE POLICY` rules are defined in code — the backend's pooled database role handles access directly under application-level scoping.
- **`pgvector` Note:** `schema.py` verifies/enables the `pgvector` extension when permitted, but vector storage and cosine queries currently run in memory with NumPy rather than SQL `vector(N)` columns.

---

## 3. Security & Privacy Controls

- Password hashing via salted `PBKDF2-HMAC-SHA256` (100,000 rounds); common/leaked password check (HIBP k-anonymity option).
- Password-confirmed account deletion (`DELETE /api/v1/auth/account`), requiring Google-only accounts to set a password first.
- BYOK API keys are stored **only** in browser `localStorage` and forwarded per request — never persisted in the database.
- Proxy-aware HTTPS redirect in production, HSTS, CSP, `X-Frame-Options: DENY`, `nosniff`, and strict production CORS.
- Anti-spam honeypot (`website`) + per-IP throttling on waitlist signup, plus HMAC-signed one-click unsubscribe (`GET`/`POST /api/v1/auth/waitlist/unsubscribe`).
