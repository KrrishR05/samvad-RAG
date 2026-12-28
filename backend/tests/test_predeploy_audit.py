"""
Pre-deployment audit verification tests:
- Cross-tenant document isolation (list, chunks, delete)
- iOS Safari / Android / Desktop audio MIME validation
- Production fail-fast when DATABASE_URL is missing
- Indic text (Hindi, Konkani, code-switched) round-trip integrity
- TTS (/voice/speak) and SSE (/query/stream) usage-limit enforcement
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.api.usage_limiter import UsageLimiter
from app.core.config import Environment, get_settings
from app.core.errors import InputValidationError
from app.core.upload_validation import validate_audio_bytes
from app.db.connection import DatabaseManager
from app.ingestion.chunker import chunk_text
from app.ingestion.store import DocumentStore
from app.main import app


def test_production_refuses_sqlite_fallback(monkeypatch: pytest.MonkeyPatch, tmp_path):
    prod_settings = get_settings().model_copy(
        update={
            "environment": Environment.PRODUCTION,
            "database_url": None,
            "cors_origins": "https://samvadai.app",
        }
    )
    monkeypatch.setattr("app.core.config.get_settings", lambda: prod_settings)
    with pytest.raises(RuntimeError, match="DATABASE_URL must be configured in production"):
        DatabaseManager(database_url=None, sqlite_db_path=tmp_path / "should_not_exist.db")


@pytest.mark.parametrize(
    "mime_type,magic_bytes",
    [
        ("audio/mp4", b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00"),
        ("video/mp4", b"\x00\x00\x00\x18ftypisom\x00\x00\x00\x00"),
        ("audio/x-m4a", b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00"),
        ("audio/m4a", b"\x00\x00\x00\x18ftypM4A \x00\x00\x00\x00"),
        ("audio/aac", b"\xff\xf1\x50\x80\x00\x1f\xfc\x00"),
        ("audio/webm;codecs=opus", b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81"),
        ("video/webm", b"\x1a\x45\xdf\xa3\x9f\x42\x86\x81"),
        ("audio/ogg;codecs=opus", b"OggS\x00\x02\x00\x00\x00\x00"),
        ("audio/wav", b"RIFF$\x00\x00\x00WAVEfmt "),
    ],
)
def test_audio_validation_accepts_mobile_and_desktop_formats(mime_type: str, magic_bytes: bytes):
    validate_audio_bytes(magic_bytes + b"\x00" * 16, content_type=mime_type)


def test_audio_validation_rejects_spoofed_text():
    with pytest.raises(InputValidationError):
        validate_audio_bytes(b"not really audio data", content_type="audio/mp4")


def test_cross_tenant_document_isolation(tmp_path):
    store = DocumentStore(db=DatabaseManager(sqlite_db_path=tmp_path / "tenant.db"))

    doc_a, created = store.register_document(
        filename="alice_secret.md",
        content_hash="hash_alice_1",
        media_type="text/markdown",
        language="en",
        user_id="usr_alice",
    )
    assert created is True
    chunks_a = chunk_text(
        text="Alice confidential research note about Indic retrieval.",
        parent_document_id=doc_a.doc_id,
        language="en",
        chunk_size=400,
        chunk_overlap=50,
    )
    store.save_chunks(doc_a.doc_id, chunks_a, user_id="usr_alice")

    # Bob cannot list Alice's document
    assert store.list_documents(user_id="usr_bob") == []
    assert len(store.list_documents(user_id="usr_alice")) == 1

    # Bob cannot fetch Alice's document or its chunks
    assert store.get_document(doc_a.doc_id, user_id="usr_bob") is None
    assert store.get_chunks_for_document(doc_a.doc_id, user_id="usr_bob") == []
    assert len(store.get_chunks_for_document(doc_a.doc_id, user_id="usr_alice")) >= 1

    # Bob cannot delete Alice's document
    assert store.delete_document(doc_a.doc_id, user_id="usr_bob") is False
    assert store.get_document(doc_a.doc_id, user_id="usr_alice") is not None

    # Alice can delete her own document
    assert store.delete_document(doc_a.doc_id, user_id="usr_alice") is True
    assert store.get_document(doc_a.doc_id, user_id="usr_alice") is None


def test_indic_hindi_konkani_code_switched_round_trip(tmp_path):
    store = DocumentStore(db=DatabaseManager(sqlite_db_path=tmp_path / "indic.db"))
    sample = (
        "संवाद एक बहुभाषी RAG अनुसंधान मंच है। "
        "कोंकणी उदाहरण: हें दस्तऐवज तपासणी खातीर तयार केलां। "
        "Code-switched: SAMVAD verifies citations [1] हिंदी आणि English दोन्ही मध्ये."
    )
    doc, created = store.register_document(
        filename="indic_sample.md",
        content_hash="hash_indic_1",
        media_type="text/markdown",
        language="hi",
        user_id="usr_indic",
    )
    assert created is True
    chunks = chunk_text(
        text=sample,
        parent_document_id=doc.doc_id,
        language="hi",
        chunk_size=500,
        chunk_overlap=50,
    )
    store.save_chunks(doc.doc_id, chunks, user_id="usr_indic")

    restored = store.get_chunks_for_document(doc.doc_id, user_id="usr_indic")
    combined = " ".join(c.text for c in restored)
    assert "संवाद" in combined
    assert "कोंकणी" in combined
    assert "तपासणी" in combined
    assert "Code-switched" in combined


def test_tts_and_stream_enforce_usage_limits(monkeypatch: pytest.MonkeyPatch):
    from fastapi import FastAPI
    from app.api.routes_documents import get_request_user_id
    from app.api.routes_query import router as query_router
    from app.api.routes_voice import router as voice_router
    from app.core.errors import register_exception_handlers

    strict_settings = get_settings().model_copy(
        update={
            "enable_usage_limits": True,
            "free_daily_text_limit": 1,
            "free_rpm_text_limit": 1,
            "free_daily_voice_limit": 1,
            "free_rpm_voice_limit": 1,
            "sarvam_api_key": "test-sarvam-api-key",
        }
    )
    limiter = UsageLimiter()
    monkeypatch.setattr("app.api.routes_voice.get_settings", lambda: strict_settings)
    monkeypatch.setattr("app.api.routes_voice.get_usage_limiter", lambda: limiter)
    monkeypatch.setattr("app.speech.tts.get_settings", lambda: strict_settings)
    monkeypatch.setattr("app.api.routes_query.get_settings", lambda: strict_settings)
    monkeypatch.setattr("app.api.routes_query.get_usage_limiter", lambda: limiter)
    monkeypatch.setattr(
        "app.api.routes_voice.SarvamTTSProvider.synthesize",
        lambda self, text, language=None, speaker=None: b"ID3\x03\x00\x00\x00\x00\x00\x00",
    )

    isolated = FastAPI()
    register_exception_handlers(isolated)
    isolated.include_router(voice_router)
    isolated.include_router(query_router)
    from app.api.routes_documents import get_optional_authenticated_user_id, get_request_user_id
    isolated.dependency_overrides[get_request_user_id] = lambda: "guest_tts_test"
    isolated.dependency_overrides[get_optional_authenticated_user_id] = lambda: "usr_tts_test"
    client = TestClient(isolated)

    # First TTS succeeds, second is blocked with 429
    r1 = client.post("/api/v1/voice/speak", json={"text": "Hello SAMVAD"})
    assert r1.status_code == 200
    r2 = client.post("/api/v1/voice/speak", json={"text": "Second call"})
    assert r2.status_code == 429

    # Stream endpoint enforces quota too and disables proxy buffering
    class _DummyOrchestrator:
        async def stream_text_query(self, **kwargs):
            yield {"event": "complete", "response": {"status": "completed"}}

    monkeypatch.setattr("app.api.routes_query.get_orchestrator", lambda: _DummyOrchestrator())
    isolated.dependency_overrides[get_request_user_id] = lambda: "guest_sse_test"
    isolated.dependency_overrides[get_optional_authenticated_user_id] = lambda: "usr_sse_test"
    s1 = client.post("/api/v1/query/stream", json={"query": "First allowed stream"})
    assert s1.status_code == 200
    assert s1.headers.get("x-accel-buffering") == "no"
    s_blocked = client.post("/api/v1/query/stream", json={"query": "Should be limited"})
    assert s_blocked.status_code == 429


def test_byok_verify_blocks_ssrf_targets_in_production():
    from fastapi import HTTPException
    from app.api.routes_query import _validate_byok_base_url_for_prod

    for bad_url in (
        "http://127.0.0.1:11434/v1",
        "http://localhost:8000/v1",
        "http://169.254.169.254/latest/meta-data",
        "http://10.0.0.1/v1",
        "http://192.168.1.1/v1",
        "ftp://example.com/v1",
    ):
        with pytest.raises(HTTPException) as exc:
            _validate_byok_base_url_for_prod(bad_url)
        assert exc.value.status_code == 400
