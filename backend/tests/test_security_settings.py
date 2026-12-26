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


@pytest.mark.asyncio
async def test_password_reset_token_single_use_and_revokes_sessions(tmp_path):
    from httpx import ASGITransport, AsyncClient
    from app.api.routes_auth import get_auth_store
    from app.main import create_app

    db_path = tmp_path / "reset_pw.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)
    user = store.create_user_with_password(
        email="reset@example.com",
        password="OldStr0ng!Password",
        name="Reset User",
        email_verified=True,
    )
    old_session = store.create_session(user.id, days_valid=7)
    created = store.create_password_reset_token("reset@example.com", ttl_minutes=30)
    assert created is not None
    _, raw_token = created

    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store
    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # Invalid token rejected
            r_bad = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": "x" * 32, "new_password": "NewStr0ng!Password9"},
            )
            assert r_bad.status_code == 400

            # Valid token updates password and revokes old session
            r_ok = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": raw_token, "new_password": "NewStr0ng!Password9"},
            )
            assert r_ok.status_code == 200
            assert store.get_user_from_token(old_session) is None
            assert store.verify_credentials("reset@example.com", "OldStr0ng!Password") is None
            assert store.verify_credentials("reset@example.com", "NewStr0ng!Password9") is not None

            # Reusing same token fails (single-use)
            r_reuse = await client.post(
                "/api/v1/auth/reset-password",
                json={"token": raw_token, "new_password": "AnotherStr0ng!Pw12"},
            )
            assert r_reuse.status_code == 400
    finally:
        app.dependency_overrides.clear()


@pytest.mark.asyncio
async def test_welcome_email_sent_once_for_new_users(tmp_path, monkeypatch):
    from httpx import ASGITransport, AsyncClient
    from app.api.routes_auth import get_auth_store
    from app.main import create_app

    welcome_sent: list[tuple[str, str | None]] = []
    verify_sent: list[tuple[str, str, str | None]] = []
    monkeypatch.setattr(
        "app.api.routes_auth.send_welcome_email",
        lambda to_email, name=None: welcome_sent.append((to_email, name)) or True,
    )
    monkeypatch.setattr(
        "app.api.routes_auth.send_verification_email",
        lambda to_email, verification_token, name=None: verify_sent.append((to_email, verification_token, name)) or True,
    )
    verify_cfg = Settings(environment=Environment.DEVELOPMENT, require_email_verification=True)
    monkeypatch.setattr("app.api.routes_auth.get_settings", lambda: verify_cfg)

    db_path = tmp_path / "welcome_email.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    store = AuthStore(db=local_db)
    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store

    try:
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as client:
            # Signup with verification enabled sends verification email ONLY (no welcome yet, no session token)
            r_su = await client.post(
                "/api/v1/auth/signup",
                json={"name": "New Person", "email": "new@example.com", "password": "Str0ng!Password99"},
            )
            assert r_su.status_code == 201
            assert r_su.json()["token"] == ""
            assert len(verify_sent) == 1
            assert welcome_sent == []

            # Failed verification sends NO welcome email
            r_bad_v = await client.post("/api/v1/auth/verify-email", json={"token": "invalid_token_123"})
            assert r_bad_v.status_code == 400
            assert welcome_sent == []

            # Valid verification returns a live session token AND sends welcome email
            _, v_token, _ = verify_sent[0]
            r_ok_v = await client.post("/api/v1/auth/verify-email", json={"token": v_token})
            assert r_ok_v.status_code == 200
            assert r_ok_v.json()["token"] != ""
            assert store.get_user_from_token(r_ok_v.json()["token"]) is not None
            assert welcome_sent == [("new@example.com", "New Person")]

            # First-time Google signup sends welcome email
            r_g1 = await client.post(
                "/api/v1/auth/google",
                json={"google_id": "g_new_1", "email": "gnew@example.com", "name": "Google New"},
            )
            assert r_g1.status_code == 200
            assert welcome_sent == [("new@example.com", "New Person"), ("gnew@example.com", "Google New")]

            # Returning Google login does NOT resend welcome email
            r_g2 = await client.post(
                "/api/v1/auth/google",
                json={"google_id": "g_new_1", "email": "gnew@example.com", "name": "Google New"},
            )
            assert r_g2.status_code == 200
            assert len(welcome_sent) == 2
    finally:
        app.dependency_overrides.clear()


