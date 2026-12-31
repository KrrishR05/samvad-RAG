"""
SAMVAD Pipeline Runtime Container

Wires Phase 2 persistence (DocumentStore), Lexical/Dense/Hybrid retrievers,
EmbeddingProvider, optional LLMGenerator, and PipelineOrchestrator together.
"""

from __future__ import annotations

import asyncio
import ctypes
import gc
from pathlib import Path
from typing import Optional

from app.analytics.metrics import MetricsStore, get_metrics_store
from app.core.config import Settings, get_settings
from app.core.logging import get_logger
from app.embeddings.interfaces import EmbeddingProvider
from app.embeddings.providers import LocalTfidfSVDProvider, OpenAICompatibleEmbeddingProvider
from app.generation.generator import BaseLLMGenerator, create_generator_from_settings
from app.guardrails.interfaces import (
    ConfidenceGuard,
    GroundingGuard,
    InputGuard,
    RelevanceGuard,
)
from app.ingestion.chunker import chunk_text
from app.ingestion.loaders import load_document_bytes
from app.ingestion.store import DocumentRecord, DocumentStatus, DocumentStore
from app.pipeline.interfaces import QueryAnalyzer, Reranker, SpeechService
from app.pipeline.orchestrator import PipelineOrchestrator, set_orchestrator
from app.retrieval.cache import RetrievalCache
from app.retrieval.dense import DenseRetriever
from app.retrieval.hybrid import HybridRetriever
from app.retrieval.lexical import LexicalRetriever
from app.retrieval.query_analyzer import IndicQueryAnalyzer
from app.retrieval.reranker import create_reranker_from_settings
from app.retrieval.router import AdaptiveRouter
from app.schemas.pipeline import ChunkStrategy
from app.speech.provider import create_speech_service_from_settings

logger = get_logger("pipeline.runtime")


def create_embedding_provider(settings: Settings) -> EmbeddingProvider:
    """Create the configured embedding provider (defaults to local TF-IDF+SVD baseline)."""
    provider = (settings.embedding_provider or "local_tfidf_svd").strip().lower()
    if provider in ("openai", "openai_compatible", "ollama") and settings.embedding_model:
        base_url = settings.embedding_base_url or (
            "http://localhost:11434/v1" if provider == "ollama" else "https://api.openai.com/v1"
        )
        return OpenAICompatibleEmbeddingProvider(
            model_name=settings.embedding_model,
            base_url=base_url,
            api_key=settings.llm_api_key,
            timeout_seconds=settings.stage_timeout_seconds,
        )
    return LocalTfidfSVDProvider(target_dimension=128)


class SamvadRuntime:
    """Owns live storage, index state, retrievers, generator, and orchestrator."""

    def __init__(
        self,
        *,
        settings: Optional[Settings] = None,
        metrics_store: Optional[MetricsStore] = None,
        generator: Optional[BaseLLMGenerator] = None,
        embedding_provider: Optional[EmbeddingProvider] = None,
        speech_service: Optional[SpeechService] = None,
        reranker: Optional[Reranker] = None,
        query_analyzer: Optional[QueryAnalyzer] = None,
    ) -> None:
        self.settings = settings or get_settings()
        self.metrics_store = (
            metrics_store if metrics_store is not None else get_metrics_store()
        )
        self.document_store = DocumentStore()

        self.embedding_provider: EmbeddingProvider = (
            embedding_provider or create_embedding_provider(self.settings)
        )
        self.lexical_retriever = LexicalRetriever()
        self.dense_retriever = DenseRetriever(
            embedding_provider=self.embedding_provider,
            persist_dir=Path(self.settings.vector_db_path),
        )
        self.hybrid_retriever = HybridRetriever(
            dense_retriever=self.dense_retriever,
            lexical_retriever=self.lexical_retriever,
        )
        self.generator: Optional[BaseLLMGenerator] = (
            generator if generator is not None else create_generator_from_settings(self.settings)
        )
        self.speech_service: Optional[SpeechService] = (
            speech_service if speech_service is not None else create_speech_service_from_settings(self.settings)
        )
        self.query_analyzer: Optional[QueryAnalyzer] = (
            query_analyzer
            if query_analyzer is not None
            else (
                IndicQueryAnalyzer(
                    vocab_provider=lambda: self.lexical_retriever._idf.keys(),
                    idf_provider=lambda: self.lexical_retriever._idf,
                )
                if self.settings.enable_query_analysis
                else None
            )
        )
        self.reranker: Optional[Reranker] = (
            reranker
            if reranker is not None
            else create_reranker_from_settings(self.settings)
        )

        self.query_router = (
            AdaptiveRouter() if self.settings.enable_adaptive_routing else None
        )
        self.retrieval_cache = (
            RetrievalCache(ttl_seconds=self.settings.retrieval_cache_ttl_seconds)
            if self.settings.enable_retrieval_cache
            else None
        )

        if self.settings.enable_guardrails:
            self.input_guard = InputGuard()
            self.confidence_guard = ConfidenceGuard(min_confidence_score=self.settings.min_retrieval_confidence)
            self.relevance_guard = RelevanceGuard(min_overlap_ratio=self.settings.min_relevance_overlap)
            self.grounding_guard = GroundingGuard()
        else:
            self.input_guard = None
            self.confidence_guard = None
            self.relevance_guard = None
            self.grounding_guard = None

        self.orchestrator = PipelineOrchestrator(
            speech_service=self.speech_service,
            query_analyzer=self.query_analyzer,
            reranker=self.reranker,
            query_router=self.query_router,
            retrieval_cache=self.retrieval_cache,
            retrievers={
                "hybrid": self.hybrid_retriever,
                "dense": self.dense_retriever,
                "lexical": self.lexical_retriever,
            },
            default_retriever_key="hybrid",
            generator=self.generator,
            input_guard=self.input_guard,
            confidence_guard=self.confidence_guard,
            relevance_guard=self.relevance_guard,
            grounding_guard=self.grounding_guard,
            metrics_store=self.metrics_store,
            settings=self.settings,
        )
        self._index_lock: Optional[asyncio.Lock] = None

    @property
    def index_lock(self) -> asyncio.Lock:
        if self._index_lock is None:
            self._index_lock = asyncio.Lock()
        return self._index_lock

    async def ensure_indexes_ready(self) -> None:
        """Rebuild in-memory/dense indexes if the DB has chunks not yet indexed in dense."""
        chunks = await asyncio.to_thread(self.document_store.get_all_chunks)
        dense_ok = await self.dense_retriever.health_check()
        if chunks and not dense_ok:
            await self.rebuild_indexes()

    async def rebuild_indexes(self) -> int:
        """Re-index all stored chunks into both Lexical and Dense retrievers off the event loop."""
        async with self.index_lock:
            chunks = await asyncio.to_thread(self.document_store.get_all_chunks)
            await asyncio.to_thread(self.lexical_retriever.build_index, chunks)
            await self.dense_retriever.build_index(chunks)
            if self.retrieval_cache is not None:
                self.retrieval_cache.invalidate()
            count = len(chunks)
            del chunks
            promoted = await asyncio.to_thread(self.document_store.promote_processed_to_indexed)
            gc.collect()
            try:
                ctypes.CDLL("libc.so.6").malloc_trim(0)
            except Exception:
                pass
            if promoted:
                logger.info(
                    "Rebuilt lexical and dense indexes (%d chunks; promoted %d processed docs to indexed).",
                    count,
                    promoted,
                )
            else:
                logger.info("Rebuilt lexical and dense indexes (%d chunks).", count)
            return count

    async def ingest_document(
        self,
        *,
        filename: str,
        raw_bytes: bytes,
        language: Optional[str] = None,
        chunk_strategy: ChunkStrategy = ChunkStrategy.SLIDING_WINDOW,
        chunk_size: int = 800,
        chunk_overlap: int = 120,
        user_id: str = "usr_samvad_default",
    ) -> tuple[DocumentRecord, bool, int]:
        """
        Parse, deduplicate, chunk, persist, and index a document.

        Returns:
            (record, duplicate, total_chunks_indexed)
        """
        loaded = await asyncio.to_thread(
            load_document_bytes,
            filename=filename,
            raw_bytes=raw_bytes,
            language=language,
            max_bytes=self.settings.max_document_upload_bytes,
        )
        record, created = await asyncio.to_thread(
            self.document_store.register_document,
            filename=loaded.filename,
            content_hash=loaded.content_hash,
            media_type=loaded.media_type,
            language=loaded.language,
            metadata=loaded.metadata,
            user_id=user_id,
        )
        if not created:
            # If a prior upload crashed or failed with 0 chunks, retry indexing
            # instead of trapping the user behind a permanent duplicate skip.
            if record.status != DocumentStatus.FAILED and record.chunk_count > 0:
                user_chunks = await asyncio.to_thread(
                    self.document_store.count_chunks, user_id=user_id
                )
                return record, True, user_chunks

        try:
            chunks = await asyncio.to_thread(
                chunk_text,
                text=loaded.content,
                parent_document_id=record.doc_id,
                strategy=chunk_strategy,
                chunk_size=chunk_size,
                chunk_overlap=chunk_overlap,
                language=loaded.language,
            )
            # Attach user_id and source filename so tiny files (e.g. "PU Hackathon password.txt")
            # remain discoverable even when the filename terms aren't repeated in the file body.
            for c in chunks:
                if c.metadata.extra is None:
                    c.metadata.extra = {}
                c.metadata.extra["user_id"] = user_id
                c.metadata.extra["filename"] = loaded.filename

            await asyncio.to_thread(
                self.document_store.save_chunks, record.doc_id, chunks, user_id=user_id
            )

            # Fast incremental index update (milliseconds instead of rebuilding all 9,500+
            # chunks across all users for 3 minutes on Render's 0.1 vCPU!).
            async with self.index_lock:
                # Clear any prior stale entries for this doc_id on retry
                self.lexical_retriever.remove_document(record.doc_id)
                await self.dense_retriever.remove_document(record.doc_id)

                if self.dense_retriever._vectors is not None and self.lexical_retriever._chunks:
                    await asyncio.to_thread(self.lexical_retriever.add_chunks, chunks)
                    await self.dense_retriever.add_chunks(chunks)
                else:
                    all_chunks = await asyncio.to_thread(self.document_store.get_all_chunks)
                    await asyncio.to_thread(self.lexical_retriever.build_index, all_chunks)
                    await self.dense_retriever.build_index(all_chunks)
                    del all_chunks
                if self.retrieval_cache is not None:
                    self.retrieval_cache.invalidate()

            await asyncio.to_thread(
                self.document_store.update_status, record.doc_id, DocumentStatus.INDEXED
            )
            updated = await asyncio.to_thread(
                self.document_store.get_document, record.doc_id, user_id=user_id
            )
            assert updated is not None
            user_chunks = await asyncio.to_thread(
                self.document_store.count_chunks, user_id=user_id
            )
            logger.info(
                "Indexed document '%s' (%s, %d chunks) incrementally.",
                loaded.filename,
                record.doc_id,
                len(chunks),
            )
            return updated, False, user_chunks
        except Exception as exc:
            await asyncio.to_thread(
                self.document_store.update_status,
                record.doc_id,
                DocumentStatus.FAILED,
                error_message=str(exc),
            )
            raise

    async def delete_document(
        self, doc_id: str, user_id: Optional[str] = None
    ) -> tuple[bool, int]:
        """Delete a document and incrementally prune it from active indexes in milliseconds."""
        deleted = await asyncio.to_thread(
            self.document_store.delete_document, doc_id, user_id=user_id
        )
        if not deleted:
            return False, 0
        async with self.index_lock:
            self.lexical_retriever.remove_document(doc_id)
            await self.dense_retriever.remove_document(doc_id)
            if self.retrieval_cache is not None:
                self.retrieval_cache.invalidate()
        user_remaining = await asyncio.to_thread(
            self.document_store.count_chunks, user_id=user_id
        )
        return True, user_remaining


_runtime: Optional[SamvadRuntime] = None


def get_runtime() -> SamvadRuntime:
    """Return the application-wide SamvadRuntime singleton."""
    global _runtime
    if _runtime is None:
        _runtime = SamvadRuntime()
    return _runtime


def set_runtime(runtime: Optional[SamvadRuntime]) -> None:
    """Override or clear the SamvadRuntime singleton (for testing)."""
    global _runtime
    _runtime = runtime
    set_orchestrator(runtime.orchestrator if runtime is not None else None)
