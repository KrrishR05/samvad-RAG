# SAMVAD — Keys & Secrets Inventory

> **Never commit actual key values to Git.** This file tracks *which* secrets exist, *where* they live, and *how* to lock them down and rotate them.

| Key / Env Variable | Purpose | Where It Lives (Local) | Where It Lives (Production) | Launch Hardening |
| :--- | :--- | :--- | :--- | :--- |
| `DATABASE_URL` | Supabase PostgreSQL (`pgvector`) connection URI | `backend/.env` | Backend host secrets (Render / Railway / Fly) | Keep RLS enabled; never expose in frontend env |
| `LLM_API_KEY` | Google Gemini / OpenAI / Groq API key (free-tier default) | `backend/.env` | Backend host secrets | Restrict key by API/referrer where supported; keep `ENABLE_USAGE_LIMITS=true` |
| `SARVAM_API_KEY` | Sarvam AI STT (`saaras:v3`) & TTS (`bulbul:v3`) key | `backend/.env` | Backend host secrets | Restrict quotas; monitor dashboard credits |
| `ELEVENLABS_API_KEY` | Optional alternate STT provider key | `backend/.env` (optional) | Backend host secrets | Remove if unused |
| `API_KEY` | Optional global API key for non-public endpoints | `backend/.env` (optional) | Backend host secrets | Generate via `secrets.token_urlsafe(32)` |
| `ADMIN_API_KEY` | Protects Pro waitlist JSON/CSV export (`X-Admin-Key`) | `backend/.env` | Backend host secrets | Required outside `development`; rotate periodically |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | SAMVAD outgoing email (waitlist thank-you & email verification) | `backend/.env` (when created) | Backend host secrets | Use Gmail 16-char App Password or Resend API SMTP key |
| `NEXT_PUBLIC_API_URL` | Public URL of FastAPI backend (not a secret) | `frontend/.env.local` | Vercel project env vars | Set to exact production backend HTTPS URL |
| User BYOK Keys (`X-LLM-API-Key`, `X-Sarvam-API-Key`) | User-supplied unlimited API keys | Browser `localStorage` only | Never stored on SAMVAD servers | Transmitted per-request over HTTPS only |

## Pre-Launch Checklist (Manual Dashboards)
- [ ] **GitHub:** Enable **Secret Scanning & Push Protection** (`Repo → Settings → Code security`).
- [ ] **GitHub:** Protect `main` branch (block force pushes).
- [ ] **Domain:** Turn on **Registrar Lock** once custom domain is purchased.
- [ ] **Cloud Keys:** Restrict Gemini / OAuth / Sarvam keys to production domain & backend IP.
- [ ] **Payments:** Enable fraud checks (Stripe Radar / Razorpay Risk) when Pro billing launches.
- [ ] **Email:** Set `SMTP_*` and flip `REQUIRE_EMAIL_VERIFICATION=true` in production.
- [ ] **Offboarding:** Rotate any shared secret the same day a team member leaves.
