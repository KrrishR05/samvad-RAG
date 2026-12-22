"""
Tests — Pre-Launch Auth Security Settings
"""

import pytest
from pydantic import ValidationError

from app.core.auth_store import AuthStore
from app.core.config import Environment, Settings
from app.core.errors import RateLimitError
from app.core.password_security import (
    SignupSpikeGuard,
    is_password_leaked_or_weak,
    validate_safe_redirect_url,
)
from app.db.connection import DatabaseManager
from app.schemas.auth import SignupRequest


def test_signup_enforces_min_8_char_password():
    with pytest.raises(ValidationError):
        SignupRequest(name="Alice", email="alice@example.com", password="short")

    ok = SignupRequest(name="Alice", email="alice@example.com", password="Str0ng!Password99")
    assert len(ok.password) >= 8


def test_common_weak_password_blocked_without_network():
    leaked, reason = is_password_leaked_or_weak("password123", enable_hibp=False)
    assert leaked is True
    assert "common" in reason.lower()

    ok, _ = is_password_leaked_or_weak("Z#9mP!xQ2vL7kR4", enable_hibp=False)
    assert ok is False


def test_safe_redirect_validation():
    allowed = ["https://samvad.ai", "http://localhost:3000"]
    assert validate_safe_redirect_url("/settings?tab=plan", allowed) == "/settings?tab=plan"
    assert validate_safe_redirect_url("https://samvad.ai/workspace", allowed) == "https://samvad.ai/workspace"
    assert validate_safe_redirect_url("https://evil.example/phish", allowed) is None
    assert validate_safe_redirect_url("//evil.example/phish", allowed) is None
    assert validate_safe_redirect_url("javascript:alert(1)", allowed) is None


def test_signup_spike_guard_throttles_burst():
    guard = SignupSpikeGuard()
    cfg = Settings(
        environment=Environment.DEVELOPMENT,
        signup_max_per_ip_per_hour=2,
        signup_spike_alert_threshold=2,
    )
    guard.check_and_record("1.2.3.4", settings=cfg)
    guard.check_and_record("1.2.3.4", settings=cfg)
    with pytest.raises(RateLimitError) as exc_info:
        guard.check_and_record("1.2.3.4", settings=cfg)
    assert exc_info.value.status_code == 429


def test_email_verification_and_session_expiry_sqlite(tmp_path):
    db_path = tmp_path / "sec_auth.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)
    user = store.create_user_with_password(
        email="verify@example.com",
        password="Str0ng!Password99",
        name="Verify User",
        email_verified=False,
        verification_token="tok_verify_12345678",
    )
    assert store.is_email_verified(user.id) is False
    assert store.verify_email_token("wrong_token") is None
    verified = store.verify_email_token("tok_verify_12345678")
    assert verified is not None
    assert store.is_email_verified(user.id) is True

    tok = store.create_session(user.id, days_valid=7)
    assert store.get_user_from_token(tok) is not None


def test_default_document_limits_configured():
    cfg = Settings(environment=Environment.DEVELOPMENT)
    assert cfg.free_max_documents_per_user == 10
    assert cfg.max_document_upload_bytes == 10 * 1024 * 1024

