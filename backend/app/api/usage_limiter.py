"""
SAMVAD Free-Tier Usage Limiter & BYOK Header Extractor

Provides toggleable per-user/IP daily and burst (RPM) usage quotas for
free-tier users, plus clean extraction of per-request Bring-Your-Own-Key (BYOK)
headers that bypass free-tier limits without persisting user keys on disk.
"""

from __future__ import annotations

import threading
import time
from collections import defaultdict
from datetime import datetime, timezone
from typing import Literal, Optional

from fastapi import Request

from app.core.config import Settings, get_settings
from app.core.errors import AuthenticationRequiredError, RateLimitError

GUEST_TRIAL_LIMIT_MESSAGE = (
    "You've used your 2 free preview queries. Sign up or log in to continue using SAMVAD."
)
EXPLICIT_LOGOUT_MESSAGE = (
    "You've been signed out. Please log in again to continue using SAMVAD."
)

FRIENDLY_LIMIT_MESSAGE = (
    "High traffic right now — please try again in a moment, "
    "or add your own API key in Settings -> Backend & Models for unlimited use."
)

UsageScope = Literal["text", "voice"]


class UsageLimiter:
    """In-memory daily + 60-second sliding-window quota tracker."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._daily_counts: dict[tuple[str, str, str], int] = defaultdict(int)
        self._rpm_timestamps: dict[tuple[str, str], list[float]] = defaultdict(list)
        self._guest_counts: dict[str, int] = defaultdict(int)

    @staticmethod
    def _today_utc() -> str:
        return datetime.now(timezone.utc).strftime("%Y-%m-%d")

    def reset(self) -> None:
        """Clear all tracked counters (useful for tests)."""
        with self._lock:
            self._daily_counts.clear()
            self._rpm_timestamps.clear()
            self._guest_counts.clear()

    def check_and_consume_guest(
        self,
        client_key: str,
        *,
        explicitly_logged_out: bool = False,
        settings: Optional[Settings] = None,
        request_id: Optional[str] = None,
        persist: bool = True,
    ) -> int:
        """
        Enforce strict unauthenticated guest preview quota (default 2 lifetime queries per IP)
        and block immediately when the user explicitly logged out.

        Returns remaining free guest queries after consuming this request.
        """
        if explicitly_logged_out:
            raise AuthenticationRequiredError(EXPLICIT_LOGOUT_MESSAGE, request_id=request_id)

        cfg = settings or get_settings()
        max_queries = cfg.guest_max_free_queries
        if max_queries <= 0:
            raise AuthenticationRequiredError(
                "Please sign in or create an account to use SAMVAD.",
                request_id=request_id,
            )

        now_iso = datetime.now(timezone.utc).isoformat()
        with self._lock:
            used = self._guest_counts.get(client_key, 0)
            if persist:
                try:
                    from app.db.connection import get_db

                    db = get_db()
                    row = db.fetch_one(
                        "SELECT query_count FROM guest_trial_usage WHERE client_key = ?",
                        (client_key,),
                    )
                    if row is not None:
                        used = max(used, int(row["query_count"]))
                except Exception:
                    # Fall back to in-memory counter if DB is temporarily unreachable
                    pass

            if used >= max_queries:
                msg = (
                    GUEST_TRIAL_LIMIT_MESSAGE
                    if max_queries == 2
                    else f"You've used your {max_queries} free preview queries. Sign up or log in to continue using SAMVAD."
                )
                raise AuthenticationRequiredError(msg, request_id=request_id)

            next_used = used + 1
            self._guest_counts[client_key] = next_used
            if persist:
                try:
                    from app.db.connection import get_db

                    db = get_db()
                    db.execute(
                        """
                        INSERT INTO guest_trial_usage (client_key, query_count, updated_at)
                        VALUES (?, ?, ?)
                        ON CONFLICT (client_key) DO UPDATE SET
                            query_count = excluded.query_count,
                            updated_at = excluded.updated_at
                        """,
                        (client_key, next_used, now_iso),
                    )
                except Exception:
                    pass

            return max(0, max_queries - next_used)

    def check_and_consume(
        self,
        scope: UsageScope,
        subject: str,
        *,
        has_byok: bool = False,
        settings: Optional[Settings] = None,
        request_id: Optional[str] = None,
    ) -> dict[str, int | bool]:
        """Enforce RPM + daily quotas when `settings.enable_usage_limits` is enabled and `has_byok` is False."""
        cfg = settings or get_settings()
        if not cfg.enable_usage_limits or has_byok:
            return {"bypassed": True}

        daily_limit = (
            cfg.free_daily_voice_limit if scope == "voice" else cfg.free_daily_text_limit
        )
        rpm_limit = cfg.free_rpm_voice_limit if scope == "voice" else cfg.free_rpm_text_limit

        now = time.time()
        cutoff = now - 60.0
        today = self._today_utc()
        rpm_key = (scope, subject)
        daily_key = (today, scope, subject)

        with self._lock:
            recent = [ts for ts in self._rpm_timestamps[rpm_key] if ts > cutoff]
            if len(recent) >= rpm_limit:
                self._rpm_timestamps[rpm_key] = recent
                raise RateLimitError(FRIENDLY_LIMIT_MESSAGE, request_id=request_id)

            used_today = self._daily_counts.get(daily_key, 0)
            if used_today >= daily_limit:
                self._rpm_timestamps[rpm_key] = recent
                raise RateLimitError(FRIENDLY_LIMIT_MESSAGE, request_id=request_id)

            recent.append(now)
            self._rpm_timestamps[rpm_key] = recent
            self._daily_counts[daily_key] = used_today + 1

            return {
                "bypassed": False,
                "used_today": used_today + 1,
                "daily_limit": daily_limit,
            }


_usage_limiter = UsageLimiter()


def get_usage_limiter() -> UsageLimiter:
    """Return the singleton free-tier usage limiter."""
    return _usage_limiter


def build_usage_subject(request: Request, user_id: Optional[str]) -> str:
    """Combine user ID and client IP to avoid trivial multi-session bypass on free tier."""
    client_ip = request.client.host if request.client else "unknown"
    uid = (user_id or "anon").strip() or "anon"
    return f"{uid}:{client_ip}"


def get_guest_client_key(request: Request) -> str:
    """Resolve a proxy-aware client IP key for unauthenticated guest trial quotas."""
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    client_ip = forwarded or (request.client.host if request.client else "unknown")
    return f"ip:{client_ip}"


def is_explicit_logout_request(request: Request) -> bool:
    """Return True when the client signals the user explicitly logged out."""
    return (request.headers.get("X-Explicit-Logout") or "").strip().lower() == "true"


def extract_byok_overrides(
    request: Request,
) -> tuple[Optional[dict[str, str]], Optional[str]]:
    """
    Read per-request BYOK headers without persisting anything on the server.

    Returns (llm_override_dict_or_None, sarvam_api_key_or_None).
    """
    provider = (request.headers.get("X-LLM-Provider") or "").strip().lower()
    api_key = (request.headers.get("X-LLM-API-Key") or "").strip()
    model = (request.headers.get("X-LLM-Model") or "").strip()
    base_url = (request.headers.get("X-LLM-Base-URL") or "").strip()
    sarvam_key = (request.headers.get("X-Sarvam-API-Key") or "").strip() or None

    llm_override: Optional[dict[str, str]] = None
    keyless_providers = ("ollama", "openai_compatible", "vllm")
    if provider and (api_key or provider in keyless_providers):
        llm_override = {
            "provider": provider,
            "api_key": api_key,
            "model": model,
            "base_url": base_url,
        }

    return llm_override, sarvam_key
