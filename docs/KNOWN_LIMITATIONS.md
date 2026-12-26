# SAMVAD-RAG — Known Limitations & Technical Risks

> Updated to reflect **actual** implemented behavior, architectural trade-offs, and areas that still require larger-scale validation.

---

## 1. Current Technical Limitations

- **Dense Retrieval Runs In-Memory with NumPy (Not `pgvector` SQL Queries Yet):**  
  `backend/app/db/schema.py` verifies and enables the `pgvector` PostgreSQL extension when permitted, but documents/chunks are not yet stored in `vector(N)` columns or queried with `pgvector` operators. Dense similarity runs in memory using L2-normalized NumPy cosine similarity (`backend/app/retrieval/dense.py`).
- **Default Embeddings Use Local TF-IDF + SVD (`LocalTfidfSVDProvider`):**  
  Without an external or local neural embedding server (`EMBEDDING_PROVIDER=openai_compatible`), dense retrieval uses deterministic character n-gram TF-IDF + TruncatedSVD (128d) rather than cross-lingual transformer embeddings. Cross-script semantic accuracy requires neural embeddings.
- **Default Reranking Is Lexical, Not a Neural Cross-Encoder:**  
  `LexicalAlignmentReranker` scores candidates using term coverage, bigram proximity, early-position bonus, and length normalization (`CrossEncoderReranker` is a backward-compatible alias subclass). Model-based reranking is available via `GeminiReranker` when `RERANKER_PROVIDER=gemini` and an API key is configured.
- **Post-Generation Grounding Check Flags Rather Than Blocks:**  
  Pre-generation guards (`RelevanceGuard`, `ConfidenceGuard`) fail closed and return `status: "abstained"` when retrieved evidence is weak. Post-generation `GroundingGuard` evaluates the generated answer and marks `grounded: false` on failure, but the main `/api/v1/query` path still returns the answer (`status: "completed"`) rather than withholding it.
- **RLS Enabled Without `CREATE POLICY` Definitions in Code:**  
  `backend/app/db/schema.py` runs `ALTER TABLE ... ENABLE ROW LEVEL SECURITY` on PostgreSQL tables, which blocks direct Supabase PostgREST `anon`/`authenticated` access by default. However, no `CREATE POLICY` SQL statements are defined in the repository — actual per-user isolation is enforced by **application-level `user_id` scoping** in the FastAPI backend.
- **Synthetic-Only Benchmark Suite So Far:**  
  Reports in `backend/benchmarks/results/` were produced on `synthetic_smoke_v1.json` (10 documents, 7 queries across `en`/`hi`/`bn`, 7 judgments). Perfect `1.0000` retrieval scores verify end-to-end wiring only, **not** real-world retrieval accuracy. Larger benchmarks with hard negatives and unanswerable queries (e.g., MSMARCO-XI) remain pending.
- **Voice Language Coverage:**  
  While `query_analyzer.py` detects Unicode ranges for 10 scripts, the current workspace UI exposes 6 voice/query languages (`en`, `hi`, `bn`, `ta`, `te`, `mr`) plus auto-detection. Low-resource and code-switched Indic accuracy has not been formally benchmarked with WER/CER suites.
- **Process-Local State for Rate Limits, Metrics & Cache:**  
  `UsageLimiter`, `RateLimiterMiddleware`, `RetrievalCache`, `MetricsStore`, and `SignupSpikeGuard` run in RAM per worker process. Scaling to multiple backend workers or replicas will require shared storage (e.g., Redis) for consistent limits and metrics.
- **Local Workspace Chat History Stored in Browser `localStorage`:**  
  User sessions and messages are isolated per `user.id` in the browser (`samvad_sessions_v1:<user_id>`), so clearing browser data removes local chat history unless explicitly shared via `/share/[id]`.

---

## 2. Deployment & External Dependency Notes

- **Google OAuth & SMTP Require Post-Deployment Credentials:**  
  Real Google account sign-in activates when `GOOGLE_CLIENT_ID` (backend) and `NEXT_PUBLIC_GOOGLE_CLIENT_ID` (frontend) are configured; otherwise local development uses `/auth/google-chooser` (strictly blocked in `ENVIRONMENT=production`). Email verification and waitlist emails require `SMTP_*` credentials.
- **Third-Party API Costs & Quotas:**  
  Gemini, OpenAI, Groq, OpenRouter, and Sarvam AI carry external rate limits and billing. Free-tier usage limits (`ENABLE_USAGE_LIMITS`) default to `false` for local testing and should be enabled before public launch.
- **Environment Constraints:**  
  Python `3.11` or `3.12` is recommended for broadest ML wheel support (host testing also runs on Python `3.14`). Dockerfiles and `docker-compose.yml` exist for deployment; CI runs on Ubuntu + Node 20 LTS.
