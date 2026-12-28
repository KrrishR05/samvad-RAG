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
    from app.api.routes_documents import require_authenticated_user_id

    app = create_app()
    app.dependency_overrides[require_authenticated_user_id] = lambda: "usr_byok_test"
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "openai", "api_key": "", "model": "gpt-4o-mini"},
        )
        assert resp.status_code == 400


@pytest.mark.asyncio
async def test_guest_two_query_limit_logout_and_auth_required_gates(monkeypatch):
    from fastapi import FastAPI
    from app.api.routes_documents import router as docs_router
    from app.api.routes_query import router as query_router
    from app.api.routes_voice import router as voice_router
    from app.api.usage_limiter import UsageLimiter
    from app.core.errors import register_exception_handlers

    limiter = UsageLimiter()
    monkeypatch.setattr("app.api.routes_query.get_usage_limiter", lambda: limiter)
    monkeypatch.setattr("app.api.routes_voice.get_usage_limiter", lambda: limiter)

    class _DummyOrch:
        async def run_text_query(self, **kwargs):
            from app.schemas.response import QueryResponse, QueryStatus
            return QueryResponse(request_id="r1", status=QueryStatus.COMPLETED, answer="ok", grounded=True)

        async def run_voice_query(self, **kwargs):
            from app.schemas.response import QueryResponse, QueryStatus
            return QueryResponse(request_id="r2", status=QueryStatus.COMPLETED, answer="ok", transcript="hi", grounded=True)

    monkeypatch.setattr("app.api.routes_query.get_orchestrator", lambda: _DummyOrch())
    monkeypatch.setattr("app.api.routes_voice.get_orchestrator", lambda: _DummyOrch())

    app = FastAPI()
    register_exception_handlers(app)
    app.include_router(docs_router)
    app.include_router(query_router)
    app.include_router(voice_router)

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Guest cannot upload, delete, or verify BYOK without signing in
        r_up = await client.post(
            "/api/v1/documents",
            files={"file": ("note.txt", b"hello", "text/plain")},
        )
        assert r_up.status_code == 401
        assert r_up.json()["error"]["code"] == "AUTH_REQUIRED"

        r_del = await client.delete("/api/v1/documents/doc-123")
        assert r_del.status_code == 401

        r_byok = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "openai", "api_key": "sk-test", "model": "gpt-4o-mini"},
        )
        assert r_byok.status_code == 401

        # Explicitly logged-out user gets blocked on query, voice, and TTS immediately
        r_out_q = await client.post(
            "/api/v1/query",
            headers={"X-Explicit-Logout": "true"},
            json={"query": "hello"},
        )
        assert r_out_q.status_code == 401
        assert r_out_q.json()["error"]["code"] == "AUTH_REQUIRED"

        r_out_tts = await client.post(
            "/api/v1/voice/speak",
            headers={"X-Explicit-Logout": "true"},
            json={"text": "hello"},
        )
        assert r_out_tts.status_code == 401

        # Fresh guest gets exactly 2 preview queries (text + voice combined); BYOK headers ignored
        byok_attempt = {
            "X-LLM-Provider": "openai",
            "X-LLM-API-Key": "sk-fake",
            "X-Forwarded-For": "203.0.113.10",
        }
        q1 = await client.post("/api/v1/query", headers=byok_attempt, json={"query": "one"})
        assert q1.status_code == 200
        assert q1.headers.get("x-guest-queries-remaining") == "1"

        q2 = await client.post(
            "/api/v1/voice/query",
            headers=byok_attempt,
            files={"audio": ("clip.wav", b"RIFF$\x00\x00\x00WAVEfmt ", "audio/wav")},
        )
        assert q2.status_code == 200
        assert q2.headers.get("x-guest-queries-remaining") == "0"

        # 3rd query blocked with 401 AUTH_REQUIRED even with BYOK headers
        q3 = await client.post("/api/v1/query", headers=byok_attempt, json={"query": "three"})
        assert q3.status_code == 401
        assert q3.json()["error"]["code"] == "AUTH_REQUIRED"


def test_extract_byok_overrides_allows_keyless_local_providers():
    from starlette.requests import Request
    from app.api.usage_limiter import extract_byok_overrides

    for prov in ("ollama", "openai_compatible", "vllm"):
        scope = {
            "type": "http",
            "method": "POST",
            "path": "/api/v1/query",
            "headers": [
                (b"x-llm-provider", prov.encode()),
                (b"x-llm-model", b"local-model"),
                (b"x-llm-base-url", b"http://localhost:1234/v1"),
            ],
        }
        llm_override, sarvam_override = extract_byok_overrides(Request(scope))
        assert llm_override is not None
        assert llm_override["provider"] == prov
        assert llm_override["model"] == "local-model"
        assert sarvam_override is None

    # Paid cloud provider without key must NOT activate override
    scope_openai = {
        "type": "http",
        "method": "POST",
        "path": "/api/v1/query",
        "headers": [(b"x-llm-provider", b"openai")],
    }
    llm_override, _ = extract_byok_overrides(Request(scope_openai))
    assert llm_override is None


def test_generator_normalizes_urls_and_gemini_prefix_and_disables_byok_fallback():
    cfg = _make_settings()
    gem = create_generator_from_override(
        cfg,
        provider="gemini",
        api_key="test-key",
        model="models/gemini-2.5-pro",
        base_url="https://generativelanguage.googleapis.com/v1beta/",
    )
    assert isinstance(gem, GeminiGenerator)
    assert gem.model_name == "gemini-2.5-pro"
    assert gem.allow_model_fallback is False

    custom = create_generator_from_override(
        cfg,
        provider="openai_compatible",
        api_key="",
        model="my-local-model",
        base_url="http://localhost:1234/v1/chat/completions/",
    )
    assert isinstance(custom, OpenAICompatibleGenerator)
    assert custom.base_url == "http://localhost:1234/v1"


@pytest.mark.asyncio
async def test_byok_verify_validates_models_404_429_and_sarvam(monkeypatch):
    import httpx
    from fastapi import FastAPI
    from app.api.routes_documents import require_authenticated_user_id
    from app.api.routes_query import router as query_router

    app = FastAPI()
    app.include_router(query_router)
    app.dependency_overrides[require_authenticated_user_id] = lambda: "usr_byok_test"

    class _FakeResp:
        def __init__(self, status_code: int, payload=None):
            self.status_code = status_code
            self._payload = payload or {}

        def json(self):
            return self._payload

    def _make_fake_client(routes: dict[str, _FakeResp]):
        class _FakeClient:
            def __init__(self, *args, **kwargs):
                pass

            async def __aenter__(self):
                return self

            async def __aexit__(self, *args):
                return False

            async def get(self, url, headers=None):
                for key, resp in routes.items():
                    if key in url:
                        return resp
                return _FakeResp(500)

        return _FakeClient

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # 1. Non-Gemini 404 on /models must NOT pass as valid
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            _make_fake_client({"api.openai.com/v1/models": _FakeResp(404)}),
        )
        r = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "openai", "api_key": "sk-test", "model": "gpt-4o-mini"},
        )
        assert r.status_code == 400
        assert "/v1" in r.json()["detail"]

        # 2. Unknown model rejected when /models returns a non-empty catalog
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            _make_fake_client({
                "api.openai.com/v1/models": _FakeResp(200, {"data": [{"id": "gpt-4o-mini"}]})
            }),
        )
        r = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "openai", "api_key": "sk-test", "model": "gpt-99-nonexistent"},
        )
        assert r.status_code == 400
        assert "gpt-99-nonexistent" in r.json()["detail"]

        # 3. Ollama llama3.2 matches llama3.2:latest
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            _make_fake_client({
                "localhost:11434/v1/models": _FakeResp(200, {"data": [{"id": "llama3.2:latest"}]})
            }),
        )
        r = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "ollama", "api_key": "", "model": "llama3.2"},
        )
        assert r.status_code == 200
        assert r.json()["valid"] is True

        # 4. 429 reports rate-limit / quota clearly
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            _make_fake_client({"api.groq.com/openai/v1/models": _FakeResp(429)}),
        )
        r = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "groq", "api_key": "gsk_test", "model": "llama-3.3-70b-versatile"},
        )
        assert r.status_code == 429

        # 5. Standalone Sarvam voice key verified when provider is default
        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            _make_fake_client({"api.sarvam.ai/text-to-speech/pronunciation-dictionary": _FakeResp(200)}),
        )
        r = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "default", "sarvam_api_key": "sk_valid"},
        )
        assert r.status_code == 200
        assert r.json()["sarvam_valid"] is True

        monkeypatch.setattr(
            httpx,
            "AsyncClient",
            _make_fake_client({"api.sarvam.ai/text-to-speech/pronunciation-dictionary": _FakeResp(403)}),
        )
        r = await client.post(
            "/api/v1/byok/verify",
            json={"provider": "default", "sarvam_api_key": "sk_invalid"},
        )
        assert r.status_code == 401
        assert "Sarvam" in r.json()["detail"]


@pytest.mark.asyncio
async def test_stream_query_forwards_byok_generator_override(monkeypatch):
    from fastapi import FastAPI
    from app.api.routes_documents import (
        get_optional_authenticated_user_id,
        get_request_user_id,
    )
    from app.api.routes_query import router as query_router

    captured = {}

    class _FakeOrchestrator:
        async def stream_text_query(self, **kwargs):
            captured.update(kwargs)
            yield {"event": "complete", "response": {"status": "completed"}}

    monkeypatch.setattr("app.api.routes_query.get_orchestrator", lambda: _FakeOrchestrator())

    app = FastAPI()
    app.include_router(query_router)
    app.dependency_overrides[get_request_user_id] = lambda: "usr_byok_test"
    app.dependency_overrides[get_optional_authenticated_user_id] = lambda: "usr_byok_test"

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post(
            "/api/v1/query/stream",
            headers={
                "X-LLM-Provider": "groq",
                "X-LLM-API-Key": "gsk_user_key",
                "X-LLM-Model": "llama-3.3-70b-versatile",
            },
            json={"query": "hello"},
        )
        assert resp.status_code == 200
        gen_override = captured.get("generator_override")
        assert isinstance(gen_override, OpenAICompatibleGenerator)
        assert gen_override.provider_name == "groq"
        assert gen_override.api_key == "gsk_user_key"
        assert gen_override.model_name == "llama-3.3-70b-versatile"


@pytest.mark.asyncio
async def test_production_ssrf_guard_blocks_query_byok_bypass(monkeypatch):
    from fastapi import FastAPI
    from app.api.routes_documents import (
        get_optional_authenticated_user_id,
        get_request_user_id,
        require_authenticated_user_id,
    )
    from app.api.routes_query import router as query_router
    from app.api.routes_voice import router as voice_router

    prod_cfg = Settings(
        environment=Environment.PRODUCTION,
        database_url="postgresql://user:pass@example.com/db",
    )
    monkeypatch.setattr("app.api.routes_query.get_settings", lambda: prod_cfg)
    monkeypatch.setattr("app.api.routes_voice.get_settings", lambda: prod_cfg)

    app = FastAPI()
    app.include_router(query_router)
    app.include_router(voice_router)
    app.dependency_overrides[get_request_user_id] = lambda: "usr_ssrf_test"
    app.dependency_overrides[get_optional_authenticated_user_id] = lambda: "usr_ssrf_test"
    app.dependency_overrides[require_authenticated_user_id] = lambda: "usr_ssrf_test"

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        headers = {
            "X-LLM-Provider": "openai_compatible",
            "X-LLM-Model": "evil",
            "X-LLM-Base-URL": "http://169.254.169.254/latest/meta-data",
        }
        r_query = await client.post("/api/v1/query", headers=headers, json={"query": "hi"})
        assert r_query.status_code == 400
        r_stream = await client.post("/api/v1/query/stream", headers=headers, json={"query": "hi"})
        assert r_stream.status_code == 400
        r_voice = await client.post(
            "/api/v1/voice/query",
            headers=headers,
            files={"audio": ("clip.wav", b"RIFF$\x00\x00\x00WAVEfmt ", "audio/wav")},
        )
        assert r_voice.status_code == 400


@pytest.mark.asyncio
async def test_openai_compatible_keyless_and_auth_error_messages(monkeypatch):
    import httpx
    from app.core.errors import GenerationError
    from app.pipeline.interfaces import ScoredChunk
    from app.schemas.pipeline import ChunkMetadata

    chunk = ScoredChunk(
        chunk_id="c1",
        text="SAMVAD supports BYOK.",
        retrieval_score=0.9,
        metadata=ChunkMetadata(chunk_id="c1", parent_document_id="d1", language="en"),
    )

    class _MockResp:
        def __init__(self, status_code: int, payload=None):
            self.status_code = status_code
            self._payload = payload or {}

        def json(self):
            return self._payload

        def raise_for_status(self):
            if self.status_code >= 400:
                raise AssertionError("Should handle 401/403/404 before raise_for_status")

    class _MockClient:
        status_to_return = 401

        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            return _MockResp(self.status_to_return, {"choices": [{"message": {"content": "ok [1]"}}]})

    monkeypatch.setattr(httpx, "AsyncClient", _MockClient)
    gen = OpenAICompatibleGenerator(
        model_name="local-model",
        base_url="http://localhost:1234/v1",
        api_key=None,
        provider_name="openai_compatible",
    )

    _MockClient.status_to_return = 200
    res = await gen.generate("test", [chunk])
    assert res.grounded is True

    _MockClient.status_to_return = 401
    with pytest.raises(GenerationError) as exc_info:
        await gen.generate("test", [chunk])
    assert "Settings -> Backend & Models" in exc_info.value.message

    _MockClient.status_to_return = 404
    with pytest.raises(GenerationError) as exc_info:
        await gen.generate("test", [chunk])
    assert "not found" in exc_info.value.message


@pytest.mark.asyncio
async def test_gemini_byok_does_not_silently_fallback_on_404(monkeypatch):
    import httpx
    from app.core.errors import GenerationError
    from app.pipeline.interfaces import ScoredChunk
    from app.schemas.pipeline import ChunkMetadata

    called_urls = []
    chunk = ScoredChunk(
        chunk_id="c1",
        text="Test evidence.",
        retrieval_score=0.9,
        metadata=ChunkMetadata(chunk_id="c1", parent_document_id="d1", language="en"),
    )

    class _MockResp:
        status_code = 404

    class _MockClient:
        def __init__(self, *args, **kwargs):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *args):
            return False

        async def post(self, url, headers=None, json=None):
            called_urls.append(url)
            return _MockResp()

    monkeypatch.setattr(httpx, "AsyncClient", _MockClient)
    gen = GeminiGenerator(
        model_name="gemini-2.5-pro",
        api_key="AIza_fake",
        allow_model_fallback=False,
    )
    with pytest.raises(GenerationError) as exc_info:
        await gen.generate("test", [chunk])
    assert len(called_urls) == 1
    assert "gemini-2.5-pro" in exc_info.value.message


def test_sarvam_client_cache_is_bounded(monkeypatch):
    import sys
    import types
    from app.speech import tts

    class _DummySarvam:
        def __init__(self, api_subscription_key: str):
            self.key = api_subscription_key

    monkeypatch.setitem(sys.modules, "sarvamai", types.SimpleNamespace(SarvamAI=_DummySarvam))
    with tts._CLIENT_CACHE_LOCK:
        tts._CLIENT_CACHE.clear()

    for idx in range(tts._MAX_CLIENT_CACHE_ITEMS + 6):
        tts._get_sarvam_client(f"sk_test_{idx}")

    assert len(tts._CLIENT_CACHE) == tts._MAX_CLIENT_CACHE_ITEMS

