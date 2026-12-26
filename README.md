<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="frontend/public/samvad-logo-dark.jpg" />
    <source media="(prefers-color-scheme: light)" srcset="frontend/public/samvad-logo.png" />
    <img src="frontend/public/samvad-logo-dark.jpg" alt="SAMVAD | संवाद — Intelligence Through Evidence" width="540" />
  </picture>

  <br />

  <p>
    A voice-first, evidence-grounded multilingual RAG workspace for Indic and English research workflows.
  </p>

  <p>
    <a href="#quick-start">Quick Start</a> &nbsp;·&nbsp;
    <a href="#key-capabilities">Capabilities</a> &nbsp;·&nbsp;
    <a href="#evaluation-results">Evaluation</a> &nbsp;·&nbsp;
    <a href="#api-reference">API Reference</a> &nbsp;·&nbsp;
    <a href="docs/architecture.md">Architecture</a>
  </p>

  [![Python](https://img.shields.io/badge/Python-3.11%2B-3776AB?logo=python&logoColor=white)](https://www.python.org/)
  [![FastAPI](https://img.shields.io/badge/FastAPI-Backend-009688?logo=fastapi&logoColor=white)](https://fastapi.tiangolo.com/)
  [![Next.js](https://img.shields.io/badge/Next.js-App%20Router-000000?logo=next.js&logoColor=white)](https://nextjs.org/)
  [![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
  [![PostgreSQL](https://img.shields.io/badge/PostgreSQL-SQLite%20Fallback-4169E1?logo=postgresql&logoColor=white)](https://www.postgresql.org/)
  [![License: MIT](https://img.shields.io/badge/License-MIT-A78BFA)](LICENSE)
</div>

---

<p align="center">
  <img src="frontend/public/samvad-og-image.png" alt="SAMVAD Launch Banner — Intelligence Through Evidence" width="100%" />
</p>

> **Demo Status:** Local-first preview ready; public live deployment URL and recorded walkthrough clip will be added upon domain launch.

**SAMVAD (संवाद)** is a full-stack, voice-first Retrieval-Augmented Generation (RAG) platform built for multilingual and Indic-language research workflows. It pairs hybrid Reciprocal Rank Fusion (BM25 + in-memory NumPy dense cosine search), lexical/Gemini reranking, citation guardrails, Universal BYOK (Bring Your Own Key), per-user workspace isolation, and real-time pipeline telemetry in one research interface.

---

## Key Capabilities

- **Hybrid Retrieval & Two-Stage Ranking**  
  Combines Okapi BM25 lexical search with **in-memory NumPy dense cosine similarity** (`LocalTfidfSVDProvider` 128d offline default or `OpenAICompatibleEmbeddingProvider`) via **Reciprocal Rank Fusion (RRF)**, adaptive query routing, TTL-bounded LRU retrieval caching, and extractive context compression. Default reranking uses **`LexicalAlignmentReranker`** (term coverage, bigram proximity, early-position bonus, length normalization), with optional **`GeminiReranker`** (`RERANKER_PROVIDER=gemini`).
- **Voice-First Multilingual & Indic Interaction**  
  Native speech-to-text and parallelized, LRU-cached text-to-speech powered by **Sarvam AI** (`saaras:v3` STT & `bulbul:v3` TTS), with pluggable ElevenLabs and Gemini STT adapters, speech transcript normalization, bilingual brand-name deduplication for TTS, and Unicode NFC normalization. Currently exposes **English, Hindi, Bengali, Tamil, Telugu, and Marathi** in the UI with auto language detection (Unicode script detection covers 10 scripts in `query_analyzer.py`).
- **Citation Guardrails & Honest Abstention**  
  **Pre-generation guards** (`RelevanceGuard`, `ConfidenceGuard`) fail closed and return `status: "abstained"` when retrieved evidence is weak. **Post-generation `GroundingGuard`** checks inline `[1]`, `[2]` citations and substantive overlap, marking `grounded: false` if verification fails while still returning the generated response (`status: "completed"`).
- **Multi-Format Ingestion & Per-User Isolation**  
  Ingests `PDF`, `DOCX`, `Markdown`, `TXT`, `HTML`, and `JSON` documents with SHA-256 deduplication and configurable chunking strategies (`sliding_window`, `semantic`, `whole_passage`). Backed by **PostgreSQL** (Supabase pooled connections) with a local **SQLite** fallback when `DATABASE_URL` is unset. Per-user document, chunk, query, and session isolation is enforced at the **application layer** (`user_id` scoping + user-namespaced browser `localStorage`). PostgreSQL `ROW LEVEL SECURITY` is enabled on all public tables without `CREATE POLICY` statements in code (blocking direct anon/authenticated PostgREST access).
- **Interactive Workspace, Auth & Observability**  
  Next.js App Router workspace featuring user-scoped sessions, clickable citations, a mobile-friendly Evidence & Pipeline Inspector overlay, SSE stage streaming, **IndexedDB-backed failed voice/text query retry**, read-only `/share/[id]` links, `Ctrl+K` command palette & keyboard shortcuts, account password management with GitHub-style **password-confirmed account deletion**, `/privacy`, `/terms`, custom `404`, SEO (`sitemap.xml` / `robots.txt`), and **P50 / P70 / P100** latency telemetry.
- **Universal BYOK, Free-Tier Limits & Security Hardening**  
  Supports **Google Gemini, OpenAI, Groq, OpenRouter, Ollama, and Custom OpenAI-Compatible** endpoints (plus optional Sarvam AI voice keys) stored strictly in browser `localStorage` and verified live via `POST /api/v1/byok/verify` before saving. Includes toggleable free-tier rate/document limits (bypassed by BYOK), proxy-aware production HTTPS redirect, security headers, waitlist anti-spam honeypot + per-IP throttling, and HMAC-signed one-click unsubscribe (`GET`/`POST /api/v1/auth/waitlist/unsubscribe`).

---

## System Architecture

```mermaid
flowchart LR
    A["Voice / Text Input"] --> B["Sarvam AI STT & Normalizer"]
    B --> C["Query Analyzer & Adaptive Router"]
    C --> D1["Okapi BM25 Lexical Index"]
    C --> D2["Dense Cosine Index (In-Memory NumPy)"]
    D1 --> E["Reciprocal Rank Fusion (RRF)"]
    D2 --> E
    E --> F["Lexical / Optional Gemini Reranker\n& Context Compressor"]
    F --> G["Pre-Gen Guards\n(Fail-Closed Abstention)"]
    G --> H["LLM Generator\n(Gemini / OpenAI / Groq / Ollama)"]
    H --> I["GroundingGuard (grounded flag)\n+ Evidence Inspector + Sarvam TTS"]
```

---

## Evaluation Results

> **Important caveat:** Current reports in `backend/benchmarks/results/` were executed on **`synthetic_smoke_v1.json`** — a **synthetic** smoke dataset of **10 documents, 7 queries (`en`: 3, `hi`: 2, `bn`: 2), and 7 judgments**. The `1.0000` retrieval scores verify **pipeline wiring only**, not real-world retrieval accuracy. Larger benchmarks with hard negatives and unanswerable questions (e.g., MSMARCO-XI) are still required before quoting accuracy claims.

### Multilingual Retrieval Smoke Check ([Phase 5 Report](backend/benchmarks/results/phase5_multilingual_speech_report.md))

| Strategy | Recall@1 | Recall@5 | MRR@5 | nDCG@5 | Avg Latency (ms) |
| :--- | :---: | :---: | :---: | :---: | :---: |
| `lexical_bm25` | 1.0000 | 1.0000 | 1.0000 | 1.0000 | 0.06 |
| `dense_tfidf_svd` | 1.0000 | 1.0000 | 1.0000 | 1.0000 | 1.02 |
| `hybrid_rrf` | 1.0000 | 1.0000 | 1.0000 | 1.0000 | 1.40 |

*STT transcript normalization check:* Raw noisy vs. `SpeechNormalizer`-cleaned transcripts both achieved `3/3 (100.0%)` HitRate@3 on the 3-query synthetic test.

### System Optimization Measurements ([Phase 6 Report](backend/benchmarks/results/phase6_research_optimization_report.md))

| Optimization | Baseline | Optimized | Impact |
| :--- | :---: | :---: | :--- |
| **`RetrievalCache` (warm hit)** | `2.473 ms` mean | `0.030 ms` mean | **98.8% latency reduction (83.0× speedup)** |
| **`ContextCompressor` (top-3 passages)** | `880 chars` (~220 tok) | `377 chars` (~94 tok) | **57.2% prompt reduction** (100% evidence retained on sample) |
| **`AdaptiveRouter` vs static RRF** | `2.23 ms` (`nDCG@5=1.0`) | `2.40 ms` (`nDCG@5=1.0`) | Zero regression on smoke dataset |

---

## Known Limitations (Summary)

- **No `pgvector` SQL storage or `CREATE POLICY` RLS rules yet:** Dense search runs in memory with NumPy, and tenant isolation is enforced in the FastAPI application layer rather than via PostgreSQL RLS policies.
- **Default reranking & grounding:** Default reranking is lexical (`LexicalAlignmentReranker`), not a neural cross-encoder (optional `GeminiReranker` available). Post-generation `GroundingGuard` sets `grounded: false` rather than blocking the answer.
- **Synthetic-only benchmarks & RAM-local limits:** Benchmarks currently use 10 synthetic documents; rate limits, caches, and metrics live in per-worker RAM.

See the full list in [docs/KNOWN_LIMITATIONS.md](docs/KNOWN_LIMITATIONS.md).

---

## Tech Stack

| Layer | Technologies |
| :--- | :--- |
| **Frontend** | Next.js 16 (App Router), React 19, TypeScript 5, Tailwind CSS 4 |
| **Backend API** | FastAPI, Starlette, Pydantic v2, Uvicorn, SSE Streaming, Custom Security Middleware |
| **Retrieval & Ranking** | Okapi BM25, In-Memory NumPy Cosine (TF-IDF SVD 128d / OpenAI-Compatible), RRF, `LexicalAlignmentReranker` / Optional `GeminiReranker` |
| **LLM & Speech** | Google Gemini, OpenAI, Groq, OpenRouter, Ollama, Custom OpenAI-Compatible (BYOK) · Sarvam AI (`saaras:v3` STT / `bulbul:v3` TTS), ElevenLabs |
| **Database & Auth** | PostgreSQL (Supabase Pooled) + SQLite fallback, Application-Level Tenant Scoping, RLS enabled, PBKDF2-HMAC-SHA256 |
| **Observability & QA** | Request-ID Logging, P50/P70/P100 Telemetry Store, Evaluation Harness, Pytest (**34 test modules**) |

---

## Project Structure

```text
samvad-rag/
├── frontend/                              # Next.js Research Workspace
│   ├── app/
│   │   ├── page.tsx                       # Main workspace, user-scoped sessions & retry
│   │   ├── documents/page.tsx             # Knowledge Base registry & multi-format uploader
│   │   ├── architecture/page.tsx          # Interactive Pipeline Explorer
│   │   ├── analytics/page.tsx             # P50/P70/P100 latency & stage analytics
│   │   ├── settings/page.tsx              # Preferences, Password, Danger Zone, Waitlist & BYOK
│   │   ├── share/[id]/page.tsx            # Public read-only shared session viewer
│   │   ├── privacy/page.tsx               # Privacy Policy
│   │   ├── terms/page.tsx                 # Terms & Conditions + copyright/grievance info
│   │   ├── not-found.tsx                  # Custom 404 page
│   │   ├── sitemap.ts / robots.ts         # Dynamic SEO routes
│   │   └── auth/                          # Google OAuth callback & local dev chooser
│   ├── components/
│   │   ├── workspace/                     # QueryComposer, ResearchMessage, InspectorDrawer, MarkdownAnswer
│   │   ├── layout/                        # AppShell, UserAccountMenu, CommandPaletteModal, ThemeProvider
│   │   ├── auth/                          # AuthModal (email/password + Google OAuth)
│   │   └── voice/                         # VoiceButton & audio controls
│   ├── context/                           # AuthContext & KnowledgeBaseContext
│   ├── hooks/                             # use-voice-recorder
│   ├── lib/                               # Typed API client, BYOK helpers, IndexedDB voiceCache
│   └── public/                            # Official brand assets & samvad-og-image.png (1200×630)
│
├── backend/                               # FastAPI RAG Orchestration Engine
│   ├── app/
│   │   ├── main.py                        # App factory, HTTPS redirect, CORS, security headers
│   │   ├── api/                           # Query, Voice, Documents, Auth, Share, Analytics, Usage Limiter
│   │   ├── pipeline/                      # State machine, orchestrator, runtime index manager
│   │   ├── ingestion/                     # Multi-format loaders (PyMuPDF, python-docx), normalizer, chunker, store
│   │   ├── retrieval/                     # BM25, NumPy dense, hybrid RRF, router, reranker, cache, compressor
│   │   ├── embeddings/                    # Local TF-IDF SVD & OpenAI-compatible providers
│   │   ├── generation/                    # Citation-linked LLM generator (Gemini / OpenAI-compatible)
│   │   ├── speech/                        # Sarvam AI / ElevenLabs STT, parallel cached TTS, normalizer
│   │   ├── guardrails/                    # Input, relevance, confidence & grounding guards
│   │   ├── db/                            # Pooled PostgreSQL/SQLite manager, schema & SQLite→PG migration
│   │   ├── analytics/                     # Bounded telemetry store & percentile calculators
│   │   └── evaluation/                    # Automated benchmark runner, loader, metrics & CLI
│   ├── benchmarks/                        # Datasets (synthetic_smoke_v1) & generated reports
│   ├── tests/                             # 34 pytest test modules
│   ├── Dockerfile
│   └── requirements.txt
│
├── scripts/
│   └── test_sarvam_call.py                # Standalone Sarvam API smoke script
├── docs/                                  # Architecture, ADRs, Roadmap, Eval Strategy, Limitations
├── .github/workflows/ci.yml               # Continuous Integration workflow
├── docker-compose.yml                     # Containerized deployment setup
├── LICENSE                                # MIT License
└── README.md
```

---

## Quick Start

### Prerequisites

- **Python** 3.11+ (3.12 recommended for ML wheel compatibility)
- **Node.js** 18+ (20 LTS recommended) and `npm`
- **PostgreSQL / Supabase** (optional — falls back cleanly to local SQLite if `DATABASE_URL` is omitted)

### 1. Configure Environment Variables

Create `backend/.env` (using `.env.example` as a template):

| Variable | Description | Required |
| :--- | :--- | :--- |
| `DATABASE_URL` | PostgreSQL / Supabase connection URI (`sslmode=require`) | Optional (SQLite fallback) |
| `LLM_PROVIDER` | Active LLM backend: `gemini`, `openai`, `groq`, `openrouter`, `ollama`, or custom OpenAI-compatible | For generation |
| `LLM_MODEL` | Model identifier (e.g., `gemini-3.5-flash-lite`, `gpt-4o-mini`) | For generation |
| `LLM_API_KEY` | Provider API key | For cloud LLMs |
| `RERANKER_PROVIDER` | `lexical` (default offline) or `gemini` (LLM-scored reranking) | No |
| `STT_PROVIDER` | Speech provider: `sarvam`, `elevenlabs`, or `gemini` | For voice features |
| `SARVAM_API_KEY` | Sarvam AI API key for Indic STT (`saaras:v3`) & TTS (`bulbul:v3`) | For Sarvam voice |
| `EMBEDDING_PROVIDER` | `local_tfidf_svd` (offline default) or `openai_compatible` | No |
| `ENABLE_USAGE_LIMITS` | Toggle per-user daily & RPM free-tier limits (`false` by default) | No |
| `FREE_DAILY_TEXT_LIMIT` | Daily text queries per free-tier user without BYOK (`20`) | No |
| `FREE_DAILY_VOICE_LIMIT` | Daily voice queries per free-tier user without BYOK (`5`) | No |
| `GOOGLE_CLIENT_ID` | Google OAuth Web Client ID (pair with `NEXT_PUBLIC_GOOGLE_CLIENT_ID`) | For live Google OAuth |
| `SMTP_HOST` / `SMTP_USER` / `SMTP_PASSWORD` | SMTP settings for verification & waitlist emails | Optional |
| `PUBLIC_SITE_URL` | Public URL used in email links & unsubscribe endpoints | Production |
| `COMPANY_MAILING_ADDRESS` | Sender address line included in waitlist email footers | Optional |
| `UNSUBSCRIBE_SECRET` | HMAC secret for signed one-click waitlist unsubscribe links | Production |
| `ADMIN_API_KEY` | Admin key for Pro waitlist inspection & CSV export | No |
| `CORS_ORIGINS` | Comma-separated allowed frontend origins | No (`http://localhost:3000`) |

### 2. Run the Backend

```bash
cd backend
python -m venv .venv
# Windows: .venv\Scripts\activate   |   macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

- API Base URL: `http://127.0.0.1:8000`
- Interactive Swagger Docs (dev only): `http://127.0.0.1:8000/docs`

### 3. Run the Frontend

```bash
cd frontend
npm install
npm run dev
```

- Research Workspace UI: `http://localhost:3000`

---

## API Reference

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/health` | Service health & database connectivity |
| `GET` | `/api/v1/pipeline/status` | User-scoped index counts & active LLM/STT readiness |
| `POST` | `/api/v1/query` | Execute text query with hybrid/dense/BM25 retrieval, reranking & citations |
| `POST` | `/api/v1/query/stream` | Real-time stage-by-stage SSE streaming query execution |
| `POST` | `/api/v1/voice/query` | Upload audio for STT transcription + grounded RAG response |
| `POST` | `/api/v1/voice/speak` | Synthesize spoken response via parallelized, cached Sarvam AI TTS |
| `POST` | `/api/v1/documents` | Ingest, normalize, deduplicate & index multi-format documents (tenant-scoped) |
| `GET` | `/api/v1/documents` | List authenticated user's indexed documents |
| `GET` | `/api/v1/documents/{doc_id}/chunks` | Inspect chunked passages for a document |
| `DELETE` | `/api/v1/documents/{doc_id}` | Delete a document & rebuild indexes (enforces ownership) |
| `GET` | `/api/v1/analytics/summary` · `/latency` | Aggregate telemetry and P50 / P70 / P100 latency stats |
| `POST` | `/api/v1/byok/verify` | Verify a BYOK LLM provider, key & model live |
| `POST` | `/api/v1/auth/signup` · `/login` · `/google` | Authentication & session management |
| `POST` | `/api/v1/auth/password` | Set or change account password |
| `DELETE` | `/api/v1/auth/account` | Permanently delete account (requires matching password) |
| `POST` | `/api/v1/auth/waitlist` | Join Pro waitlist (honeypot + per-IP rate limit) |
| `GET` / `POST` | `/api/v1/auth/waitlist/unsubscribe` | Signed one-click waitlist unsubscribe (RFC 8058) |
| `GET` | `/api/v1/auth/waitlist/export.csv` | Export Pro waitlist entries as CSV (`X-Admin-Key`) |
| `POST` / `GET` | `/api/v1/share` · `/share/{id}` | Create and fetch read-only shared sessions |

---

## Testing & Evaluation

Run the full backend test suite (**34 test modules**):

```bash
cd backend
pytest -v
```

Run the automated evaluation CLI:

```bash
cd backend
python -m app.evaluation.cli --help
```

---

## Documentation

- [System Architecture](docs/architecture.md)
- [Architectural Decision Records (ADRs)](docs/DECISIONS.md)
- [Evaluation Strategy](docs/EVALUATION_STRATEGY.md)
- [Engineering Roadmap](docs/ROADMAP.md)
- [Known Limitations](docs/KNOWN_LIMITATIONS.md)
- [Keys & Secrets Inventory](docs/KEYS_AND_SECRETS.md)

---

## License

This project is released under the [MIT License](LICENSE).
