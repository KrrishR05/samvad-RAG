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


@pytest.mark.asyncio
async def test_security_headers_present_on_responses(monkeypatch):
    from httpx import ASGITransport, AsyncClient
    from types import SimpleNamespace
    from app.main import create_app

    monkeypatch.setattr("app.api.routes_health.get_db", lambda: SimpleNamespace(is_postgres=False))
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.get("/health")
        assert resp.status_code == 200
        assert resp.headers.get("x-content-type-options") == "nosniff"
        assert resp.headers.get("x-frame-options") == "DENY"
        assert resp.headers.get("referrer-policy") == "strict-origin-when-cross-origin"
        assert "frame-ancestors 'none'" in resp.headers.get("content-security-policy", "")


def test_production_blocks_x_user_id_spoofing(monkeypatch):
    from app.api.routes_documents import get_request_user_id

    prod_cfg = Settings(environment=Environment.PRODUCTION)
    monkeypatch.setattr("app.api.routes_documents.get_settings", lambda: prod_cfg)
    assert get_request_user_id(authorization=None, x_user_id="usr_victim_123") == "guest_anonymous"
    assert get_request_user_id(authorization=None, x_user_id="guest_abc123") == "guest_abc123"


@pytest.mark.asyncio
async def test_delete_account_requires_valid_password_sqlite(tmp_path):
    from httpx import ASGITransport, AsyncClient
    from app.api.routes_auth import get_auth_store
    from app.main import create_app

    db_path = tmp_path / "delete_auth.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)
    user = store.create_user_with_password(
        email="remove@example.com",
        password="Str0ng!Password99",
        name="Remove User",
        email_verified=True,
    )
    token = store.create_session(user.id, days_valid=7)

    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store
    headers = {"Authorization": f"Bearer {token}"}

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # Missing password -> 400
            r_empty = await client.request(
                "DELETE",
                "/api/v1/auth/account",
                headers=headers,
                json={"password": ""},
            )
            assert r_empty.status_code == 400
            assert store.get_user_from_token(token) is not None

            # Wrong password -> 403 and account remains intact
            r_wrong = await client.request(
                "DELETE",
                "/api/v1/auth/account",
                headers=headers,
                json={"password": "WrongPassword!1"},
            )
            assert r_wrong.status_code == 403
            assert store.get_user_from_token(token) is not None

            # Correct password -> 200 and session/account purged
            r_ok = await client.request(
                "DELETE",
                "/api/v1/auth/account",
                headers=headers,
                json={"password": "Str0ng!Password99"},
            )
            assert r_ok.status_code == 200
            assert store.get_user_from_token(token) is None
            assert store.get_user_by_id(user.id) is None
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_google_user_must_set_password_before_delete_sqlite(tmp_path):
    from httpx import ASGITransport, AsyncClient
    from app.api.routes_auth import get_auth_store
    from app.main import create_app

    db_path = tmp_path / "google_pw.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)
    g_user = store.create_or_update_google_user(
        google_id="goog_test_123",
        email="oauth@example.com",
        name="OAuth User",
    )
    assert g_user.has_password is False
    token = store.create_session(g_user.id, days_valid=7)

    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store
    headers = {"Authorization": f"Bearer {token}"}

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # Cannot delete without setting password first
            r_blocked = await client.request(
                "DELETE",
                "/api/v1/auth/account",
                headers=headers,
                json={"confirm_text": "DELETE"},
            )
            assert r_blocked.status_code == 400
            assert store.get_user_by_id(g_user.id) is not None

            # Set password
            r_set = await client.post(
                "/api/v1/auth/password",
                headers=headers,
                json={"new_password": "Str0ng!Password99"},
            )
            assert r_set.status_code == 200
            assert r_set.json()["user"]["has_password"] is True

            # Wrong password fails with 403
            r_bad = await client.request(
                "DELETE",
                "/api/v1/auth/account",
                headers=headers,
                json={"password": "WrongPassword!9"},
            )
            assert r_bad.status_code == 403

            # Matching password deletes account
            r_del = await client.request(
                "DELETE",
                "/api/v1/auth/account",
                headers=headers,
                json={"password": "Str0ng!Password99"},
            )
            assert r_del.status_code == 200
            assert store.get_user_by_id(g_user.id) is None
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_https_redirect_enforced_in_production_only():
    from fastapi import FastAPI
    from httpx import ASGITransport, AsyncClient
    from app.api.middleware import HTTPSRedirectMiddleware

    prod_app = FastAPI()
    prod_app.add_middleware(
        HTTPSRedirectMiddleware,
        settings=Settings(environment=Environment.PRODUCTION),
    )

    @prod_app.get("/api/v1/ping")
    async def ping():
        return {"ok": True}

    @prod_app.get("/health")
    async def health():
        return {"status": "healthy"}

    transport = ASGITransport(app=prod_app)
    async with AsyncClient(transport=transport, base_url="http://samvad.ai") as client:
        r_http = await client.get("/api/v1/ping", follow_redirects=False)
        assert r_http.status_code == 301
        assert r_http.headers["location"].startswith("https://samvad.ai/api/v1/ping")

        r_https = await client.get(
            "/api/v1/ping",
            headers={"X-Forwarded-Proto": "https"},
            follow_redirects=False,
        )
        assert r_https.status_code == 200

        r_health = await client.get("/health", follow_redirects=False)
        assert r_health.status_code == 200


@pytest.mark.asyncio
async def test_waitlist_honeypot_blocks_spam_bots(tmp_path):
    from httpx import ASGITransport, AsyncClient
    from app.api.routes_auth import get_auth_store
    from app.main import create_app

    db_path = tmp_path / "spam_waitlist.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)

    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            r_bot = await client.post(
                "/api/v1/auth/waitlist",
                json={"email": "bot@spam.example", "website": "https://spam.example"},
            )
            assert r_bot.status_code == 400
            assert store.is_on_waitlist("bot@spam.example") is False
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_waitlist_signed_unsubscribe_removes_entry(tmp_path):
    from httpx import ASGITransport, AsyncClient
    from app.api.routes_auth import get_auth_store
    from app.core.mailer import build_unsubscribe_token
    from app.main import create_app

    db_path = tmp_path / "unsub_waitlist.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)
    store.add_to_waitlist(email="member@example.com", name="Member")
    assert store.is_on_waitlist("member@example.com") is True

    valid_token = build_unsubscribe_token("member@example.com")
    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # Tampered token rejected
            r_bad = await client.get(
                "/api/v1/auth/waitlist/unsubscribe",
                params={"email": "member@example.com", "token": "badtoken"},
            )
            assert r_bad.status_code == 400
            assert store.is_on_waitlist("member@example.com") is True

            # Valid signed token removes user (GET)
            r_ok = await client.get(
                "/api/v1/auth/waitlist/unsubscribe",
                params={"email": "member@example.com", "token": valid_token},
            )
            assert r_ok.status_code == 200
            assert store.is_on_waitlist("member@example.com") is False

            # Re-add and verify RFC 8058 POST one-click unsubscribe
            store.add_to_waitlist(email="member@example.com", name="Member")
            r_post = await client.post(
                "/api/v1/auth/waitlist/unsubscribe",
                params={"email": "member@example.com", "token": valid_token},
            )
            assert r_post.status_code == 200
            assert store.is_on_waitlist("member@example.com") is False
    finally:
        app.dependency_overrides.clear()


