"""
SAMVAD Configuration System

Centralized, typed configuration using pydantic-settings.
All configuration values are loaded from environment variables
with sensible defaults for development.
"""

from __future__ import annotations

from enum import Enum
from typing import Optional

from pydantic import Field, model_validator
from pydantic_settings import BaseSettings


class Environment(str, Enum):
    DEVELOPMENT = "development"
    STAGING = "staging"
    PRODUCTION = "production"


class STTProvider(str, Enum):
    SARVAM = "sarvam"
    ELEVENLABS = "elevenlabs"
    GEMINI = "gemini"


class Settings(BaseSettings):
    """
    Application settings loaded from environment variables.

    For local development, create a `.env` file in the project root or backend/
    directory based on `.env.example`.
    """

    # --- Application ---
    environment: Environment = Field(
        default=Environment.DEVELOPMENT,
        description="Runtime environment",
    )
    app_name: str = Field(default="samvad-api", description="Service name")
    app_version: str = Field(default="0.1.0", description="API version")
    debug: bool = Field(default=False, description="Enable debug mode")

    # --- Server ---
    backend_host: str = Field(default="0.0.0.0", description="Bind host")
    backend_port: int = Field(default=8000, ge=1, le=65535, description="Bind port")
    cors_origins: str = Field(
        default="http://localhost:3000",
        description="Comma-separated allowed CORS origins",
    )

    # --- Upload Limits ---
    max_audio_upload_bytes: int = Field(
        default=10 * 1024 * 1024,  # 10 MB
        gt=0,
        description="Maximum allowed voice audio upload size in bytes",
    )

    # --- Speech-to-Text ---
    sarvam_api_key: Optional[str] = Field(
        default=None,
        description="Sarvam AI API key for Indic STT",
    )
    elevenlabs_api_key: Optional[str] = Field(
        default=None,
        description="ElevenLabs API key (alternative STT provider)",
    )
    stt_provider: STTProvider = Field(
        default=STTProvider.SARVAM,
        description="Active STT provider: 'sarvam' | 'elevenlabs'",
    )

    # --- LLM ---
    llm_provider: str = Field(
        default="",
        description="LLM provider identifier: openai, ollama, or gemini",
    )
    llm_base_url: str = Field(
        default="",
        description="Base URL for OpenAI-compatible, vLLM, or Ollama LLM endpoints",
    )
    llm_api_key: Optional[str] = Field(
        default=None,
        description="API key for the LLM provider",
    )
    llm_model: str = Field(
        default="",
        description="LLM model identifier",
    )

    # --- Embeddings ---
    embedding_provider: str = Field(
        default="local_tfidf_svd",
        description="Embedding provider: local_tfidf_svd or openai_compatible",
    )
    embedding_base_url: str = Field(
        default="",
        description="Base URL for OpenAI-compatible or Ollama embedding endpoints",
    )
    embedding_model: str = Field(
        default="",
        description="Embedding model identifier",
    )

    # --- Storage & Database ---
    database_url: Optional[str] = Field(
        default=None,
        description=(
            "Primary database connection string. If set to a PostgreSQL URI "
            "(e.g. postgresql://user:pass@localhost:5432/samvad), PostgreSQL is used. "
            "If omitted, SAMVAD falls back to local SQLite (sqlite_db_path)."
        ),
    )
    sqlite_db_path: str = Field(
        default="./data/samvad.db",
        description="Path to the local SQLite database for document and chunk metadata",
    )
    vector_db_path: str = Field(
        default="./data/vector_index",
        description="Path to the local vector index directory",
    )
    max_document_upload_bytes: int = Field(
        default=10 * 1024 * 1024,
        gt=0,
        description="Maximum document upload size in bytes",
    )

    # --- Ingestion ---
    dataset_cache_dir: str = Field(
        default="./data/datasets",
        description="Cache directory for downloaded datasets",
    )

    # --- Retrieval ---
    retrieval_top_k: int = Field(
        default=10,
        ge=1,
        description="Number of candidates from initial retrieval",
    )
    rerank_top_k: int = Field(
        default=5,
        ge=1,
        description="Number of candidates after reranking",
    )
    reranker_provider: str = Field(
        default="lexical",
        description="Reranker strategy: 'lexical', 'gemini', or 'none'",
    )
    enable_query_analysis: bool = Field(
        default=True,
        description="Enable Indic/multilingual query analysis and intent detection",
    )
    enable_adaptive_routing: bool = Field(
        default=True,
        description="Enable adaptive query routing (Phase 6 — M6.1)",
    )
    enable_retrieval_cache: bool = Field(
        default=True,
        description="Enable retrieval candidate caching for latency optimization (Phase 6 — M6.2)",
    )
    retrieval_cache_ttl_seconds: float = Field(
        default=300.0,
        gt=0.0,
        description="TTL in seconds for cached retrieval results",
    )
    enable_context_compression: bool = Field(
        default=False,
        description="Enable sentence-level context compression before generation (Phase 6 — M6.3)",
    )

    # --- Pipeline ---
    pipeline_timeout_seconds: float = Field(
        default=30.0,
        gt=0.0,
        description="Maximum total pipeline execution time in seconds",
    )
    stage_timeout_seconds: float = Field(
        default=10.0,
        gt=0.0,
        description="Maximum execution time per pipeline stage in seconds",
    )
    max_retries: int = Field(
        default=2,
        ge=0,
        description="Maximum retries for recoverable stage failures",
    )

    # --- Guardrails & Trust (Phase 4) ---
    enable_guardrails: bool = Field(
        default=True,
        description="Enable Phase 4 guardrails: input prompt-injection, confidence, relevance, and grounding",
    )
    min_retrieval_confidence: float = Field(
        default=0.15,
        ge=0.0,
        le=1.0,
        description="Minimum retrieval or reranking score required by ConfidenceGuard",
    )
    min_relevance_overlap: float = Field(
        default=0.05,
        ge=0.0,
        le=1.0,
        description="Minimum keyword overlap ratio required by RelevanceGuard",
    )

    # --- Security & Rate Limiting (Phase 4) ---
    api_key: Optional[str] = Field(
        default=None,
        description="Optional API key required for non-public API endpoints (X-API-Key or Bearer token)",
    )
    admin_api_key: Optional[str] = Field(
        default=None,
        description="Optional admin API key for waitlist inspection and CSV export",
    )
    google_client_id: Optional[str] = Field(
        default=None,
        description="Google OAuth 2.0 Web Client ID for real Sign in with Google token verification",
    )
    enable_rate_limiting: bool = Field(
        default=False,
        description="Enable client IP rate limiting",
    )
    rate_limit_requests_per_minute: int = Field(
        default=60,
        gt=0,
        description="Maximum requests per minute per IP for query/documents",
    )
    rate_limit_voice_per_minute: int = Field(
        default=20,
        gt=0,
        description="Maximum requests per minute per IP for voice TTS/STT",
    )
    enable_usage_limits: bool = Field(
        default=False,
        description="Enable toggleable free-tier per-user daily and RPM usage limits (bypassed when user supplies BYOK)",
    )
    free_daily_text_limit: int = Field(
        default=20,
        gt=0,
        description="Maximum daily text RAG queries per free-tier user without BYOK",
    )
    free_daily_voice_limit: int = Field(
        default=5,
        gt=0,
        description="Maximum daily voice RAG queries per free-tier user without BYOK",
    )
    free_max_documents_per_user: int = Field(
        default=10,
        gt=0,
        description="Maximum indexed documents per free-tier user when enable_usage_limits is True",
    )
    free_rpm_text_limit: int = Field(
        default=5,
        gt=0,
        description="Maximum text RAG queries per minute per free-tier user without BYOK",
    )
    free_rpm_voice_limit: int = Field(
        default=2,
        gt=0,
        description="Maximum voice RAG queries per minute per free-tier user without BYOK",
    )
    guest_max_free_queries: int = Field(
        default=2,
        ge=0,
        description="Maximum total free preview queries allowed per unauthenticated guest IP before sign-in is required",
    )
    session_max_age_days: int = Field(
        default=7,
        ge=1,
        le=90,
        description="Maximum session lifetime in days before users are automatically logged out",
    )
    min_password_length: int = Field(
        default=8,
        ge=8,
        le=128,
        description="Minimum password length enforced on signup",
    )
    check_leaked_passwords: bool = Field(
        default=True,
        description="Check new passwords against common blocklist and HIBP k-anonymity API",
    )
    require_email_verification: bool = Field(
        default=False,
        description="Require new email signups to verify their email before logging in (enable after SMTP setup)",
    )
    signup_max_per_ip_per_hour: int = Field(
        default=10,
        gt=0,
        description="Maximum new account signups allowed per IP address per hour",
    )
    signup_spike_alert_threshold: int = Field(
        default=30,
        gt=0,
        description="Log a security alert when total global signups exceed this count in 1 hour",
    )
    allowed_redirect_origins: str = Field(
        default="http://localhost:3000",
        description="Comma-separated origins permitted for auth redirects and callbacks",
    )

    # --- Logging ---
    log_level: str = Field(
        default="INFO",
        description="Logging level: DEBUG, INFO, WARNING, ERROR, CRITICAL",
    )

    # --- Email / Notifications (Resend HTTPS API or SMTP) & Compliance ---
    resend_api_key: str = Field(
        default="",
        description="Optional Resend API key for HTTPS email delivery (recommended on Render free tier where SMTP ports are blocked)",
    )
    public_site_url: str = Field(
        default="http://localhost:3000",
        description="Public base URL used in emails, unsubscribe links, and verification callbacks",
    )
    company_mailing_address: str = Field(
        default="SAMVAD | India",
        description="Postal address or sender location included in waitlist email footers",
    )
    unsubscribe_secret: str = Field(
        default="",
        description="HMAC secret used to sign one-click waitlist unsubscribe tokens",
    )
    minimum_signup_age: int = Field(
        default=13,
        ge=13,
        le=21,
        description="Minimum age required to register a SAMVAD account",
    )
    smtp_host: str = Field(default="", description="SMTP host (e.g. smtp.gmail.com, smtp.resend.com)")
    smtp_port: int = Field(default=587, description="SMTP port (587 for TLS, 465 for SSL)")
    smtp_user: str = Field(default="", description="SMTP username / email address")
    smtp_password: str = Field(default="", description="SMTP password or app password")
    smtp_from_email: str = Field(default="samvad.support@gmail.com", description="Sender email address")
    smtp_from_name: str = Field(default="SAMVAD | संवाद", description="Sender display name")
    smtp_use_tls: bool = Field(default=True, description="Enable STARTTLS encryption")

    model_config = {
        "env_file": ".env",
        "env_file_encoding": "utf-8",
        "case_sensitive": False,
    }

    @model_validator(mode="after")
    def _validate_cross_fields(self) -> "Settings":
        if self.stage_timeout_seconds > self.pipeline_timeout_seconds:
            raise ValueError(
                "stage_timeout_seconds cannot exceed pipeline_timeout_seconds."
            )
        if self.environment == Environment.PRODUCTION and "*" in self.cors_origin_list:
            raise ValueError(
                "Wildcard CORS origin '*' is not permitted in production."
            )
        return self

    @property
    def cors_origin_list(self) -> list[str]:
        """Parse comma-separated CORS origins into a non-empty list."""
        return [
            origin.strip()
            for origin in self.cors_origins.split(",")
            if origin.strip()
        ]


# Singleton instance
_settings: Optional[Settings] = None


def get_settings() -> Settings:
    """Return the application settings singleton."""
    global _settings
    if _settings is None:
        _settings = Settings()
    return _settings
