"""
SAMVAD API Security & Rate Limiting Middleware (Phase 4 — M4.3)

Provides:
- ApiKeyMiddleware: Token authentication via X-API-Key or Authorization Bearer header.
- RateLimiterMiddleware: Sliding-window in-memory rate limiter per client IP.
- SecurityHeadersMiddleware: Hardened HTTP security headers on every response.
"""

from __future__ import annotations

import time
from collections import defaultdict
from typing import Callable, Optional

from fastapi import Request, Response
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.core.config import Settings, get_settings
from app.core.logging import get_logger

logger = get_logger("api.middleware")

# Endpoints exempt from API key and strict rate limiting
PUBLIC_PATHS = {
    "/health",
    "/docs",
    "/openapi.json",
    "/redoc",
}


class ApiKeyMiddleware(BaseHTTPMiddleware):
    """
    Validates API key for non-public endpoints when settings.api_key is configured.
    Supports either 'X-API-Key: <key>' or 'Authorization: Bearer <key>'.
    """

    def __init__(self, app, settings: Optional[Settings] = None) -> None:
        super().__init__(app)
        self.settings = settings or get_settings()

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        # Preflight OPTIONS requests always proceed (CORS)
        if request.method == "OPTIONS":
            return await call_next(request)

        # Public endpoints bypass authentication
        path = request.url.path.rstrip("/") or "/"
        if path in PUBLIC_PATHS or path.startswith("/api/v1/auth"):
            return await call_next(request)

        expected_key = self.settings.api_key
        if not expected_key:
            # When no API key is configured, allow all traffic (dev mode)
            return await call_next(request)

        # Check X-API-Key header
        provided_key = request.headers.get("X-API-Key")
        if not provided_key:
            # Check Authorization: Bearer <token>
            auth_header = request.headers.get("Authorization", "")
            if auth_header.startswith("Bearer "):
                provided_key = auth_header[7:].strip()

        if not provided_key or provided_key != expected_key:
            logger.warning(
                "Unauthorized access attempt to %s from client %s",
                request.url.path,
                request.client.host if request.client else "unknown",
            )
            return JSONResponse(
                status_code=401,
                content={
                    "error": "Unauthorized",
                    "detail": "Invalid or missing API key. Provide a valid key via 'X-API-Key' or 'Authorization: Bearer <key>'.",
                },
            )

        return await call_next(request)


class RateLimiterMiddleware(BaseHTTPMiddleware):
    """
    In-memory sliding window rate limiter per client IP address.
    Protects query and voice synthesis endpoints against exhaustion and denial-of-service.
    """

    def __init__(self, app, settings: Optional[Settings] = None) -> None:
        super().__init__(app)
        self.settings = settings or get_settings()
        # Storage: client_ip -> list of timestamps
        self._standard_requests: dict[str, list[float]] = defaultdict(list)
        self._voice_requests: dict[str, list[float]] = defaultdict(list)

    def _is_rate_limited(
        self,
        ip: str,
        bucket: dict[str, list[float]],
        limit: int,
        window_seconds: float = 60.0,
    ) -> bool:
        now = time.time()
        cutoff = now - window_seconds

        # Prune old timestamps
        history = [ts for ts in bucket[ip] if ts > cutoff]
        if len(history) >= limit:
            bucket[ip] = history
            return True

        history.append(now)
        bucket[ip] = history
        return False

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        if not self.settings.enable_rate_limiting or request.method == "OPTIONS":
            return await call_next(request)

        path = request.url.path.rstrip("/")
        if path in PUBLIC_PATHS:
            return await call_next(request)

        client_ip = request.client.host if request.client else "unknown"

        # Apply specific rate limit based on endpoint category
        if path.startswith("/api/v1/voice"):
            limit = self.settings.rate_limit_voice_per_minute
            bucket = self._voice_requests
        else:
            limit = self.settings.rate_limit_requests_per_minute
            bucket = self._standard_requests

        if self._is_rate_limited(client_ip, bucket, limit):
            logger.warning("Rate limit exceeded for client %s on %s", client_ip, path)
            return JSONResponse(
                status_code=429,
                headers={"Retry-After": "60"},
                content={
                    "error": "Too Many Requests",
                    "detail": f"Rate limit of {limit} requests per minute exceeded. Please retry after 60 seconds.",
                },
            )

        return await call_next(request)


class SecurityHeadersMiddleware(BaseHTTPMiddleware):
    """Attach hardened HTTP security headers to all API responses."""

    def __init__(self, app, settings: Optional[Settings] = None) -> None:
        super().__init__(app)
        self.settings = settings or get_settings()

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(self), geolocation=()")
        response.headers.setdefault("X-XSS-Protection", "0")
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        )
        if request.url.path.startswith("/api/v1/auth"):
            response.headers.setdefault("Cache-Control", "no-store")
        if self.settings.environment.value == "production":
            response.headers.setdefault(
                "Strict-Transport-Security",
                "max-age=31536000; includeSubDomains; preload",
            )
        return response


class HTTPSRedirectMiddleware(BaseHTTPMiddleware):
    """Redirect plain HTTP requests to HTTPS in production (proxy-aware)."""

    def __init__(self, app, settings: Optional[Settings] = None) -> None:
        super().__init__(app)
        self.settings = settings or get_settings()

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        if self.settings.environment.value != "production":
            return await call_next(request)

        # Keep container health probes working over internal HTTP
        if request.url.path.rstrip("/") == "/health":
            return await call_next(request)

        forwarded_proto = request.headers.get("x-forwarded-proto", "").split(",")[0].strip().lower()
        effective_scheme = forwarded_proto or request.url.scheme.lower()
        if effective_scheme == "http":
            https_url = str(request.url.replace(scheme="https"))
            return RedirectResponse(url=https_url, status_code=301)

        return await call_next(request)
