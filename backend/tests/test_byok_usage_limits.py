"""
Tests — Toggleable Usage Limits, Universal BYOK Overrides, and Admin Waitlist Export
"""

import pytest
from httpx import ASGITransport, AsyncClient

from app.api.routes_auth import get_auth_store
from app.api.usage_limiter import UsageLimiter
from app.core.auth_store import AuthStore
from app.core.config import Environment, Settings
from app.core.errors import RateLimitError
from app.db.connection import DatabaseManager
from app.generation.generator import (
    GeminiGenerator,
    OpenAICompatibleGenerator,
    create_generator_from_override,
)
from app.main import create_app


def _make_settings(**overrides) -> Settings:
    return Settings(
        environment=Environment.DEVELOPMENT,
        enable_usage_limits=overrides.get("enable_usage_limits", False),
        free_daily_text_limit=overrides.get("free_daily_text_limit", 2),
        free_daily_voice_limit=overrides.get("free_daily_voice_limit", 1),
        free_rpm_text_limit=overrides.get("free_rpm_text_limit", 2),
        free_rpm_voice_limit=overrides.get("free_rpm_voice_limit", 2),
    )


def test_usage_limiter_bypassed_when_disabled():
    limiter = UsageLimiter()
    cfg = _make_settings(enable_usage_limits=False, free_daily_text_limit=1)
    for _ in range(5):
        res = limiter.check_and_consume("text", "u1:127.0.0.1", has_byok=False, settings=cfg)
        assert res["bypassed"] is True


def test_usage_limiter_enforces_daily_and_rpm_when_enabled():
    limiter = UsageLimiter()
    cfg = _make_settings(enable_usage_limits=True, free_daily_text_limit=2, free_rpm_text_limit=5)
    assert limiter.check_and_consume("text", "u1:127.0.0.1", settings=cfg)["used_today"] == 1
    assert limiter.check_and_consume("text", "u1:127.0.0.1", settings=cfg)["used_today"] == 2
    with pytest.raises(RateLimitError) as exc_info:
        limiter.check_and_consume("text", "u1:127.0.0.1", settings=cfg)
    assert exc_info.value.status_code == 429
    assert "own API key" in exc_info.value.message


def test_usage_limiter_bypassed_with_byok():
    limiter = UsageLimiter()
    cfg = _make_settings(enable_usage_limits=True, free_daily_text_limit=1, free_rpm_text_limit=1)
    assert limiter.check_and_consume("text", "u1:127.0.0.1", has_byok=False, settings=cfg)["used_today"] == 1
    # Exhausted for free user, but BYOK passes unlimited
    for _ in range(3):
        assert limiter.check_and_consume("text", "u1:127.0.0.1", has_byok=True, settings=cfg)["bypassed"] is True


def test_byok_generator_overrides_supported_providers():
    cfg = _make_settings()
    gem = create_generator_from_override(cfg, provider="gemini", api_key="test-key")
    assert isinstance(gem, GeminiGenerator)
    assert gem.model_name == "gemini-2.5-flash"

    for prov, expected_url in (
        ("openai", "https://api.openai.com/v1"),
        ("groq", "https://api.groq.com/openai/v1"),
        ("openrouter", "https://openrouter.ai/api/v1"),
        ("ollama", "http://localhost:11434/v1"),
    ):
        gen = create_generator_from_override(cfg, provider=prov, api_key="k" if prov != "ollama" else None)
        assert isinstance(gen, OpenAICompatibleGenerator)
        assert gen.base_url == expected_url


@pytest.mark.asyncio
async def test_waitlist_list_and_csv_export(tmp_path, monkeypatch):
    db_path = tmp_path / "test_waitlist.db"
    local_db = DatabaseManager(database_url=None, sqlite_db_path=str(db_path))
    monkeypatch.setattr("app.core.auth_store.get_db", lambda: local_db)
    store = AuthStore(db_path=str(db_path))
    store.add_to_waitlist("alice@example.com", name="Alice")
    store.add_to_waitlist("bob@example.com", name="Bob")

    app = create_app()
    app.dependency_overrides[get_auth_store] = lambda: store
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        res_json = await client.get("/api/v1/auth/waitlist/entries")
        assert res_json.status_code == 200
        data = res_json.json()
        assert data["total"] == 2
        assert [e["email"] for e in data["entries"]] == ["alice@example.com", "bob@example.com"]

        res_csv = await client.get("/api/v1/auth/waitlist/export.csv")
        assert res_csv.status_code == 200
        assert "text/csv" in res_csv.headers["content-type"]
        assert "alice@example.com" in res_csv.text
        assert "bob@example.com" in res_csv.text


@pytest.mark.asyncio
async def test_byok_verify_rejects_missing_key():
    app = create_app()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "openai", "api_key": "", "model": "gpt-4o-mini"},
        )
        assert resp.status_code == 400

