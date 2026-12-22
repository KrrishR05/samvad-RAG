"""
SAMVAD Auth Security Utilities

Provides:
- Privacy-preserving leaked password checks (local common list + HIBP k-anonymity range API)
- Safe redirect origin validation (blocks open redirects to external domains)
- Signup spike guard (per-IP hourly throttle + global spike security warning log)
"""

from __future__ import annotations

import hashlib
import threading
import time
from collections import defaultdict
from typing import Optional
from urllib.parse import urlparse

import httpx

from app.core.config import Settings, get_settings
from app.core.errors import RateLimitError
from app.core.logging import get_logger

logger = get_logger("core.password_security")

_COMMON_WEAK_PASSWORDS: frozenset[str] = frozenset(
    {
        "password",
        "password1",
        "password123",
        "12345678",
        "123456789",
        "1234567890",
        "qwerty123",
        "qwertyuiop",
        "letmein1",
        "welcome1",
        "admin123",
        "iloveyou",
        "india123",
        "samvad123",
    }
)


def is_password_leaked_or_weak(
    password: str,
    *,
    enable_hibp: bool = True,
    timeout_seconds: float = 3.0,
) -> tuple[bool, str]:
    """
    Check whether *password* is trivially common or appears in Have I Been Pwned.

    Uses HIBP's k-anonymity range API so only the first 5 hex characters of the
    SHA-1 digest ever leave the server. Fails open cleanly if offline.
    """
    if password.strip().lower() in _COMMON_WEAK_PASSWORDS:
        return True, "This password is too common and easily guessed. Please choose a stronger password."

    if not enable_hibp:
        return False, ""

    sha1_hex = hashlib.sha1(password.encode("utf-8")).hexdigest().upper()
    prefix, suffix = sha1_hex[:5], sha1_hex[5:]
    try:
        resp = httpx.get(
            f"https://api.pwnedpasswords.com/range/{prefix}",
            headers={"Add-Padding": "true", "User-Agent": "SAMVAD-Auth-Check"},
            timeout=timeout_seconds,
        )
        if resp.status_code == 200:
            for line in resp.text.splitlines():
                parts = line.split(":")
                if len(parts) == 2 and parts[0].strip().upper() == suffix:
                    count = int(parts[1].strip())
                    if count > 0:
                        return (
                            True,
                            "This password has appeared in a known data breach. Please choose a different password.",
                        )
    except Exception as exc:
        logger.debug("HIBP leaked password check skipped (network/timeout): %s", exc)

    return False, ""


def validate_safe_redirect_url(
    url: Optional[str],
    allowed_origins: Optional[list[str]] = None,
) -> Optional[str]:
    """Allow only relative paths (starting with single '/') or URLs on configured origins."""
    if not url:
        return None
    cleaned = url.strip()
    if cleaned.startswith("/") and not cleaned.startswith("//"):
        return cleaned

    origins = allowed_origins
    if origins is None:
        raw = get_settings().allowed_redirect_origins
        origins = [o.strip().rstrip("/").lower() for o in raw.split(",") if o.strip()]
    else:
        origins = [o.strip().rstrip("/").lower() for o in origins if o.strip()]

    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return None
    candidate_origin = f"{parsed.scheme}://{parsed.netloc}".lower()
    if candidate_origin in origins:
        return cleaned
    return None


class SignupSpikeGuard:
    """Tracks hourly signups per IP and globally to block bots and log surge alerts."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._ip_events: dict[str, list[float]] = defaultdict(list)
        self._global_events: list[float] = []
        self._last_alert_ts: float = 0.0

    def reset(self) -> None:
        with self._lock:
            self._ip_events.clear()
            self._global_events.clear()
            self._last_alert_ts = 0.0

    def check_and_record(
        self,
        client_ip: str,
        *,
        settings: Optional[Settings] = None,
    ) -> None:
        cfg = settings or get_settings()
        now = time.time()
        cutoff = now - 3600.0

        with self._lock:
            ip_recent = [t for t in self._ip_events[client_ip] if t > cutoff]
            if len(ip_recent) >= cfg.signup_max_per_ip_per_hour:
                self._ip_events[client_ip] = ip_recent
                logger.warning(
                    "SECURITY: Signup burst limit reached for IP %s (%d/hr)",
                    client_ip,
                    len(ip_recent),
                )
                raise RateLimitError(
                    "Too many signup attempts from this network. Please try again later."
                )

            ip_recent.append(now)
            self._ip_events[client_ip] = ip_recent

            self._global_events = [t for t in self._global_events if t > cutoff]
            self._global_events.append(now)

            if (
                len(self._global_events) >= cfg.signup_spike_alert_threshold
                and now - self._last_alert_ts > 900.0
            ):
                self._last_alert_ts = now
                logger.warning(
                    "SECURITY ALERT: Signup spike detected — %d signups in the last hour (threshold=%d)",
                    len(self._global_events),
                    cfg.signup_spike_alert_threshold,
                )


_signup_guard = SignupSpikeGuard()


def get_signup_guard() -> SignupSpikeGuard:
    return _signup_guard
