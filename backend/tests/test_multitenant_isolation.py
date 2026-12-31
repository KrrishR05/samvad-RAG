"""
Tests — Multi-Tenant Retrieval Isolation, Session History Guard, & Self-Healing Index Status

Reproduces and prevents the exact bugs where:
  1. A user with many chunks drowned out another user's chunks during global top_k retrieval.
  2. RetrievalCache keys did not include user_id.
  3. Standalone questions ("what is demandbase", "what is demandbase what does it do")
     were hijacked as follow-ups to unrelated prior turns and cited session-conversation-history (0.9).
  4. Documents left in PROCESSED state after a crash kept /pipeline/status showing 0 docs / 0 chunks.
"""

from __future__ import annotations

from typing import Optional, Sequence

import pytest

from app.analytics.metrics import MetricsStore
from app.core.config import Settings
from app.db.connection import DatabaseManager
from app.ingestion.store import DocumentStatus, DocumentStore
from app.pipeline.interfaces import GenerationResult, ScoredChunk
from app.pipeline.orchestrator import _contextualize_query
from app.pipeline.runtime import SamvadRuntime, set_runtime
from app.retrieval.cache import RetrievalCache


class _EchoLLM:
    provider_name = "stub"
    model_name = "stub-llm"

    async def generate(
        self,
        query: str,
        context: Sequence[ScoredChunk],
        language: Optional[str] = None,
    ) -> GenerationResult:
        return GenerationResult(
            answer=f"Evidence: {context[0].text[:120]} [1]",
            grounded=True,
            confidence_score=0.9,
            sources_used=[context[0].chunk_id],
        )


def test_retrieval_cache_is_scoped_by_user_id():
    cache = RetrievalCache(max_entries=10, ttl_seconds=60.0)
    chunks_a = [ScoredChunk(chunk_id="a1", text="User A secret", retrieval_score=0.9)]
    chunks_b = [ScoredChunk(chunk_id="b1", text="User B doc", retrieval_score=0.8)]

    cache.set("what is demandbase", "en", "hybrid", 5, chunks_a, user_id="usr_a")
    assert cache.get("what is demandbase", "en", "hybrid", 5, user_id="usr_b") is None
    assert cache.get("what is demandbase", "en", "hybrid", 5, user_id="usr_a")[0].chunk_id == "a1"

    cache.set("what is demandbase", "en", "hybrid", 5, chunks_b, user_id="usr_b")
    assert cache.get("what is demandbase", "en", "hybrid", 5, user_id="usr_a")[0].chunk_id == "a1"
    assert cache.get("what is demandbase", "en", "hybrid", 5, user_id="usr_b")[0].chunk_id == "b1"


def test_contextualize_query_does_not_hijack_standalone_questions():
    unrelated_history = [
        {
            "query": "hi",
            "answer": "SAMVAD is an intelligent voice-first multilingual RAG platform.",
        }
    ]
    q1, ctx1, _ = _contextualize_query("what is demandbase", unrelated_history)
    assert ctx1 is False
    assert q1 == "what is demandbase"

    q2, ctx2, _ = _contextualize_query("what is demandbase what does it do", unrelated_history)
    assert ctx2 is False
    assert q2 == "what is demandbase what does it do"

    # Genuine follow-up still contextualizes
    related_history = [
        {
            "query": "what is demandbase",
            "answer": "Demandbase is an account-based Go-To-Market platform.",
        }
    ]
    q3, ctx3, summary3 = _contextualize_query("explain more", related_history)
    assert ctx3 is True
    assert "what is demandbase" in q3
    assert summary3 is not None and "Demandbase" in summary3


@pytest.mark.asyncio
async def test_large_neighbor_corpus_cannot_crowd_out_another_user_or_leak(tmp_path):
    settings = Settings(
        _env_file=None,
        environment="development",
        database_url="",
        sqlite_db_path=str(tmp_path / "iso.db"),
        vector_db_path=str(tmp_path / "vec"),
        enable_query_analysis=False,
        enable_adaptive_routing=False,
    )
    rt = SamvadRuntime(
        settings=settings,
        metrics_store=MetricsStore(),
        generator=_EchoLLM(),
    )
    rt.document_store = DocumentStore(
        db=DatabaseManager(sqlite_db_path=tmp_path / "iso.db")
    )
    set_runtime(rt)
    try:
        # User A uploads a huge noisy corpus full of "demandbase" mentions (easily > old fetch_k=30)
        noisy_text = "\n\n".join(
            f"Paper {i}: Demandbase market research benchmark study with analysis of B2B revenue pipelines."
            for i in range(180)
        ).encode("utf-8")
        await rt.ingest_document(
            filename="user_a_huge.txt",
            raw_bytes=noisy_text,
            user_id="usr_noisy_a",
        )

        # User B uploads a tiny 1-chunk document about Demandbase
        user_b_doc = (
            b"Demandbase is the leading account-based Go-To-Market (GTM) platform for B2B enterprises. "
            b"UserBUniqueToken99."
        )
        rec_b, dup_b, _ = await rt.ingest_document(
            filename="user_b_jd.txt",
            raw_bytes=user_b_doc,
            user_id="usr_small_b",
        )
        assert dup_b is False
        assert rec_b.status == DocumentStatus.INDEXED

        # User A queries first (populates cache)
        resp_a = await rt.orchestrator.run_text_query(
            query="what is demandbase",
            user_id="usr_noisy_a",
            retriever_strategy="hybrid",
        )
        assert resp_a.status.value == "completed"
        assert all("UserBUniqueToken99" not in s.text for s in resp_a.sources)

        # User B queries the exact same question inside an unrelated "hi" session
        resp_b = await rt.orchestrator.run_text_query(
            query="what is demandbase",
            user_id="usr_small_b",
            retriever_strategy="hybrid",
            history=[{"query": "hi", "answer": "SAMVAD is a voice-first RAG platform."}],
        )
        assert resp_b.status.value == "completed"
        assert len(resp_b.sources) == 1
        assert "UserBUniqueToken99" in resp_b.sources[0].text
        assert resp_b.sources[0].passage_id != "session-conversation-history"

        # User C with NO uploaded documents must abstain honestly (not echo "hi" session turn)
        resp_c = await rt.orchestrator.run_text_query(
            query="what is demandbase what does it do",
            user_id="usr_empty_c",
            retriever_strategy="hybrid",
            history=[{"query": "hi", "answer": "SAMVAD is a voice-first RAG platform."}],
        )
        assert resp_c.status.value == "abstained"
        assert not any(s.passage_id == "session-conversation-history" for s in resp_c.sources)
    finally:
        set_runtime(None)


@pytest.mark.asyncio
async def test_rebuild_indexes_promotes_stuck_processed_docs_to_indexed(tmp_path):
    settings = Settings(
        _env_file=None,
        environment="development",
        database_url="",
        sqlite_db_path=str(tmp_path / "heal.db"),
        vector_db_path=str(tmp_path / "vec"),
    )
    rt = SamvadRuntime(
        settings=settings,
        metrics_store=MetricsStore(),
        generator=_EchoLLM(),
    )
    rt.document_store = DocumentStore(
        db=DatabaseManager(sqlite_db_path=tmp_path / "heal.db")
    )
    set_runtime(rt)
    try:
        rec, _, _ = await rt.ingest_document(
            filename="stuck.txt",
            raw_bytes=b"Demandbase helps B2B teams align account-based marketing and sales.",
            user_id="usr_heal",
        )
        # Simulate crash between save_chunks() and update_status(INDEXED)
        rt.document_store.update_status(rec.doc_id, DocumentStatus.PROCESSED)
        assert rt.document_store.get_document(rec.doc_id, user_id="usr_heal").status == DocumentStatus.PROCESSED

        await rt.rebuild_indexes()
        healed = rt.document_store.get_document(rec.doc_id, user_id="usr_heal")
        assert healed is not None
        assert healed.status == DocumentStatus.INDEXED
        assert healed.chunk_count >= 1
    finally:
        set_runtime(None)
