"""
SAMVAD Retrieval — Dense

Vector similarity retriever backed by an EmbeddingProvider and L2-normalized
cosine search (with optional on-disk persistence under `vector_db_path`).
"""

from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Optional, Sequence

import numpy as np

from app.core.errors import RetrievalError
from app.embeddings.interfaces import EmbeddingProvider
from app.embeddings.providers import LocalTfidfSVDProvider
from app.ingestion.chunker import DocumentChunk
from app.pipeline.interfaces import ScoredChunk
from app.retrieval.lexical import chunk_filename_stem
from app.schemas.pipeline import ChunkMetadata


def _chunk_embed_text(chunk: DocumentChunk) -> str:
    stem = chunk_filename_stem(chunk)
    return f"{stem}\n{chunk.text}" if stem else chunk.text


def _l2_normalize_vec(vec: np.ndarray) -> np.ndarray:
    norm = float(np.linalg.norm(vec))
    if norm == 0.0:
        return vec.astype(np.float32)
    return (vec / norm).astype(np.float32)


class DenseRetriever:
    """Dense cosine-similarity retriever implementing the canonical Retriever protocol."""

    strategy_name = "dense"

    def __init__(
        self,
        embedding_provider: Optional[EmbeddingProvider] = None,
        *,
        persist_dir: Optional[Path | str] = None,
        min_score: float = 0.0,
    ) -> None:
        self.embedding_provider: EmbeddingProvider = (
            embedding_provider or LocalTfidfSVDProvider()
        )
        self.persist_dir: Optional[Path] = Path(persist_dir) if persist_dir else None
        self.min_score = min_score
        self._chunks: list[DocumentChunk] = []
        self._vectors: Optional[np.ndarray] = None

    async def build_index(self, chunks: Sequence[DocumentChunk]) -> None:
        """Embed *chunks*, store normalized vectors in memory, and persist if configured."""
        new_chunks = list(chunks)
        if not new_chunks:
            self._chunks = []
            self._vectors = None
            if self.persist_dir:
                await asyncio.to_thread(self._clear_persisted)
            return

        texts = [_chunk_embed_text(chunk) for chunk in new_chunks]
        fit_transform_fn = getattr(self.embedding_provider, "fit_and_transform", None)
        if callable(fit_transform_fn):
            # Single-pass fit+transform offloaded to a worker thread so the event loop
            # stays completely responsive to /health probes on constrained CPUs.
            vectors = await asyncio.to_thread(fit_transform_fn, texts)
        else:
            fit_fn = getattr(self.embedding_provider, "fit", None)
            if callable(fit_fn):
                await asyncio.to_thread(fit_fn, texts)
            vectors = await self.embedding_provider.embed_documents(texts)

        if vectors.ndim != 2 or vectors.shape[0] != len(new_chunks):
            raise RetrievalError("Dense index build produced mismatched vector dimensions.")

        new_vectors = vectors.astype(np.float32)
        # Swap atomically so concurrent retrievers never see mismatched chunks/vectors
        self._chunks = new_chunks
        self._vectors = new_vectors

        if self.persist_dir:
            from app.core.config import get_settings

            # Ephemeral free-tier production disks wipe on restart; skipping redundant
            # full-corpus JSON serialization saves transient RAM during indexing.
            if get_settings().environment.value != "production":
                await asyncio.to_thread(self._save_persisted_snapshot, new_chunks, new_vectors)

    async def add_chunks(self, chunks: Sequence[DocumentChunk]) -> None:
        """Incrementally embed and append *chunks* without rebuilding the entire dense corpus."""
        new_items = list(chunks)
        if not new_items:
            return
        if not self._chunks or self._vectors is None:
            await self.build_index(new_items)
            return

        texts = [_chunk_embed_text(chunk) for chunk in new_items]
        new_vecs = await self.embedding_provider.embed_documents(texts)
        if new_vecs.ndim != 2 or new_vecs.shape[0] != len(new_items):
            raise RetrievalError("Incremental dense embedding produced mismatched shape.")
        if new_vecs.shape[1] != self._vectors.shape[1]:
            raise RetrievalError("Incremental embedding dimension does not match existing index.")

        merged_chunks = [*self._chunks, *new_items]
        merged_vectors = np.vstack([self._vectors, new_vecs.astype(np.float32)])
        self._chunks = merged_chunks
        self._vectors = merged_vectors

        if self.persist_dir:
            from app.core.config import get_settings

            if get_settings().environment.value != "production":
                await asyncio.to_thread(self._save_persisted_snapshot, merged_chunks, merged_vectors)

    async def remove_document(self, doc_id: str) -> int:
        """Incrementally drop all vectors/chunks for *doc_id* without re-embedding survivors."""
        if not self._chunks or self._vectors is None:
            return 0
        keep_indices = [
            idx
            for idx, chunk in enumerate(self._chunks)
            if getattr(getattr(chunk, "metadata", None), "parent_document_id", None) != doc_id
        ]
        removed = len(self._chunks) - len(keep_indices)
        if removed == 0:
            return 0
        if not keep_indices:
            self._chunks = []
            self._vectors = None
            if self.persist_dir:
                await asyncio.to_thread(self._clear_persisted)
            return removed

        kept_chunks = [self._chunks[i] for i in keep_indices]
        kept_vectors = self._vectors[keep_indices].astype(np.float32, copy=False)
        self._chunks = kept_chunks
        self._vectors = kept_vectors

        if self.persist_dir:
            from app.core.config import get_settings

            if get_settings().environment.value != "production":
                await asyncio.to_thread(self._save_persisted_snapshot, kept_chunks, kept_vectors)
        return removed

    def load_index(self) -> bool:
        """
        Restore vectors and chunk metadata from `persist_dir` if present.

        Returns True if an index was loaded, False otherwise.
        """
        if not self.persist_dir:
            return False
        vectors_path = self.persist_dir / "vectors.npz"
        chunks_path = self.persist_dir / "chunks.json"
        if not vectors_path.exists() or not chunks_path.exists():
            return False

        raw_chunks = json.loads(chunks_path.read_text(encoding="utf-8"))
        self._chunks = [
            DocumentChunk(
                text=item["text"],
                metadata=ChunkMetadata.model_validate(item["metadata"]),
            )
            for item in raw_chunks
        ]
        with np.load(vectors_path) as data:
            self._vectors = data["vectors"].astype(np.float32)

        # Deterministic local TF-IDF/SVD providers need vocabulary fitted to embed queries.
        fit_fn = getattr(self.embedding_provider, "fit", None)
        if callable(fit_fn) and self._chunks:
            fit_fn([chunk.text for chunk in self._chunks])

        return len(self._chunks) > 0 and self._vectors is not None

    def _save_persisted(self) -> None:
        if not self.persist_dir or self._vectors is None:
            return
        self._save_persisted_snapshot(self._chunks, self._vectors)

    def _save_persisted_snapshot(
        self, chunks: Sequence[DocumentChunk], vectors: np.ndarray
    ) -> None:
        if not self.persist_dir:
            return
        self.persist_dir.mkdir(parents=True, exist_ok=True)
        # Uncompressed savez avoids zlib CPU spikes on constrained free-tier containers.
        np.savez(self.persist_dir / "vectors.npz", vectors=vectors)
        serialized = [
            {"text": chunk.text, "metadata": chunk.metadata.model_dump(mode="json")}
            for chunk in chunks
        ]
        (self.persist_dir / "chunks.json").write_text(
            json.dumps(serialized, ensure_ascii=False),
            encoding="utf-8",
        )

    def _clear_persisted(self) -> None:
        if not self.persist_dir:
            return
        for filename in ("vectors.npz", "chunks.json"):
            target = self.persist_dir / filename
            if target.exists():
                target.unlink()

    async def retrieve(
        self,
        query: str,
        top_k: int = 10,
        language: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Sequence[ScoredChunk]:
        """Return top-k chunks ranked by cosine similarity against *query*."""
        if top_k <= 0:
            raise ValueError("top_k must be positive.")
        if not query or not query.strip() or not self._chunks or self._vectors is None:
            return []

        query_vec = _l2_normalize_vec(await self.embedding_provider.embed_query(query))
        if query_vec.shape[0] != self._vectors.shape[1]:
            raise RetrievalError(
                f"Query embedding dimension {query_vec.shape[0]} does not match "
                f"index dimension {self._vectors.shape[1]}."
            )

        similarities = self._vectors @ query_vec
        scored: list[tuple[float, int]] = []
        for idx, sim in enumerate(similarities.tolist()):
            chunk = self._chunks[idx]
            if user_id:
                extra = getattr(chunk.metadata, "extra", None) or {}
                chunk_uid = extra.get("user_id")
                if chunk_uid != user_id and not (
                    not chunk_uid and user_id == "usr_samvad_default"
                ):
                    continue
            if language and chunk.metadata.language and chunk.metadata.language != language:
                continue
            if sim > self.min_score:
                scored.append((sim, idx))

        scored.sort(key=lambda item: item[0], reverse=True)
        return [
            ScoredChunk(
                chunk_id=self._chunks[idx].metadata.chunk_id,
                text=self._chunks[idx].text,
                retrieval_score=round(float(score), 6),
                retrieval_method=self.strategy_name,
                metadata=self._chunks[idx].metadata,
            )
            for score, idx in scored[:top_k]
        ]

    async def health_check(self) -> bool:
        return len(self._chunks) > 0 and self._vectors is not None
