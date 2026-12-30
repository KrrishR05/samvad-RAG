"""
SAMVAD — Adaptive Voice-Enabled RAG
Main FastAPI Application

This is the entry point for the backend server.
Run with:  uvicorn app.main:app --reload
"""

from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager
from typing import AsyncGenerator

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.middleware import (
    ApiKeyMiddleware,
    HTTPSRedirectMiddleware,
    RateLimiterMiddleware,
    SecurityHeadersMiddleware,
)
from app.api.routes_analytics import router as analytics_router
from app.api.routes_auth import router as auth_router
from app.api.routes_documents import router as documents_router
from app.api.routes_health import router as health_router
from app.api.routes_query import router as query_router
from app.api.routes_share import router as share_router
from app.api.routes_voice import router as voice_router
from app.core.config import get_settings
from app.core.errors import register_exception_handlers
from app.core.logging import RequestIdMiddleware, get_logger, setup_logging
from app.pipeline.runtime import get_runtime

logger = get_logger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncGenerator[None, None]:
    """Application lifespan: startup and shutdown hooks."""
    setup_logging()
    settings = get_settings()
    logger.info(
        "SAMVAD API starting — env=%s, version=%s",
        settings.environment.value,
        settings.app_version,
    )
    if settings.environment.value == "production":
        if not settings.enable_rate_limiting:
            logger.warning("SECURITY: ENABLE_RATE_LIMITING is False in production.")
        if not settings.enable_usage_limits:
            logger.warning("SECURITY: ENABLE_USAGE_LIMITS is False in production.")
        if not settings.unsubscribe_secret:
            logger.warning("SECURITY: UNSUBSCRIBE_SECRET is empty in production.")
        if not settings.admin_api_key and not settings.api_key:
            logger.warning("SECURITY: ADMIN_API_KEY/API_KEY is empty in production.")
    from app.db.connection import get_db
    from app.db.schema import init_database_tables
    db = get_db()
    init_database_tables(db)

    async def _warm_indexes() -> None:
        try:
            await get_runtime().ensure_indexes_ready()
        except Exception as exc:
            logger.warning("Background index warm-up failed: %s", exc)

    # Start index warm-up in the background so Uvicorn begins serving /health
    # immediately instead of timing out Render health checks on slow free-tier CPUs.
    warmup_task = asyncio.create_task(_warm_indexes())
    try:
        yield
    finally:
        if not warmup_task.done():
            warmup_task.cancel()
        db.close()
        logger.info("SAMVAD API shutting down.")


def create_app() -> FastAPI:
    """Application factory."""
    settings = get_settings()
    is_prod = settings.environment.value == "production"
    expose_docs = settings.debug or not is_prod

    app = FastAPI(
        title="SAMVAD API",
        description="Adaptive Voice-Enabled RAG — Speak. Retrieve. Ground.",
        version=settings.app_version,
        docs_url="/docs" if expose_docs else None,
        redoc_url="/redoc" if expose_docs else None,
        openapi_url="/openapi.json" if expose_docs else None,
        lifespan=lifespan,
    )

    # --- Request Correlation ---
    app.add_middleware(RequestIdMiddleware)

    # --- CORS (tightened in production) ---
    app.add_middleware(
        CORSMiddleware,
        allow_origins=settings.cors_origin_list,
        allow_origin_regex=None if is_prod else r"https?://(localhost|127\.0\.0\.1)(:[0-9]+)?",
        allow_credentials=True,
        allow_methods=["GET", "POST", "PATCH", "PUT", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-API-Key",
            "X-Admin-Key",
            "X-Request-ID",
            "X-User-ID",
            "X-LLM-Provider",
            "X-LLM-API-Key",
            "X-LLM-Model",
            "X-LLM-Base-URL",
            "X-Sarvam-API-Key",
            "X-Explicit-Logout",
        ],
        expose_headers=[
            "X-Request-ID",
            "X-Guest-Queries-Remaining",
        ],
    )

    # --- HTTPS Enforcement (production), Security Headers, Rate Limiting & API Key ---
    app.add_middleware(HTTPSRedirectMiddleware, settings=settings)
    app.add_middleware(SecurityHeadersMiddleware, settings=settings)
    app.add_middleware(RateLimiterMiddleware, settings=settings)
    app.add_middleware(ApiKeyMiddleware, settings=settings)

    # --- Exception handlers ---
    register_exception_handlers(app)

    # --- Routers ---
    app.include_router(health_router)
    app.include_router(auth_router)
    app.include_router(query_router)
    app.include_router(voice_router)
    app.include_router(analytics_router)
    app.include_router(documents_router)
    app.include_router(share_router)

    return app


app = create_app()
