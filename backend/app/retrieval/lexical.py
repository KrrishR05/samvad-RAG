"""
SAMVAD Retrieval — Lexical (Okapi BM25)

Unicode- and Indic-script-aware Okapi BM25 sparse retriever conforming
to the canonical Retriever protocol.
"""

from __future__ import annotations

import math
import re
import unicodedata
from collections import Counter
from pathlib import Path
from typing import Optional, Sequence

from app.ingestion.chunker import DocumentChunk
from app.pipeline.interfaces import ScoredChunk
from app.retrieval.spell_corrector import find_best_vocab_match

_SEP_RE = re.compile(r"[_\-\.]+")


def chunk_filename_stem(chunk: DocumentChunk) -> str:
    """Return a clean searchable filename stem (without extension) if present in metadata."""
    meta = getattr(chunk, "metadata", None)
    if not meta:
        return ""
    extra = getattr(meta, "extra", None) or {}
    raw_name = extra.get("filename") or extra.get("doc_filename") or ""
    if not raw_name or not isinstance(raw_name, str):
        return ""
    stem = Path(raw_name).stem
    return _SEP_RE.sub(" ", stem).strip()


def tokenize_unicode(text: str) -> list[str]:
    """
    Tokenize Unicode text while preserving Indic combining marks (matras, virama).

    Python's `re` `\\w+` splits Devanagari words at combining marks (`Mc`/`Mn`)
    like 'ा', 'ि', 'ो', '्'. Grouping `L*`, `M*`, and `N*` categories keeps
    Indic words intact.
    """
    if not text:
        return []
    normalized = unicodedata.normalize("NFC", text).lower()
    tokens: list[str] = []
    current: list[str] = []
    for ch in normalized:
        cat = unicodedata.category(ch)
        if cat[0] in ("L", "M", "N"):
            current.append(ch)
        elif current:
            tokens.append("".join(current))
            current.clear()
    if current:
        tokens.append("".join(current))
    return tokens


def _chunk_belongs_to_user(chunk: DocumentChunk, user_id: Optional[str]) -> bool:
    if not user_id:
        return True
    meta = getattr(chunk, "metadata", None)
    if not meta:
        return False
    extra = getattr(meta, "extra", None) or {}
    chunk_uid = extra.get("user_id")
    if chunk_uid == user_id:
        return True
    if not chunk_uid and user_id == "usr_samvad_default":
        return True
    return False


class LexicalRetriever:
    """
    In-memory Okapi BM25 retriever built over DocumentChunks.

    Supports language metadata filtering and empty-corpus safety.
    """

    strategy_name = "lexical"

    def __init__(
        self,
        chunks: Sequence[DocumentChunk] = (),
        *,
        k1: float = 1.5,
        b: float = 0.75,
    ) -> None:
        if k1 <= 0:
            raise ValueError("BM25 k1 must be positive.")
        if not (0.0 <= b <= 1.0):
            raise ValueError("BM25 b must be in [0, 1].")

        self.k1 = k1
        self.b = b
        self._chunks: list[DocumentChunk] = []
        self._doc_freqs: list[Counter[str]] = []
        self._doc_lens: list[int] = []
        self._df: Counter[str] = Counter()
        self._idf: dict[str, float] = {}
        self._avgdl: float = 0.0

        if chunks:
            self.build_index(chunks)

    def _chunk_tokens(self, chunk: DocumentChunk) -> list[str]:
        stem = chunk_filename_stem(chunk)
        combined = f"{stem}\n{chunk.text}" if stem else chunk.text
        return tokenize_unicode(combined)

    def _recompute_stats(self) -> None:
        n = len(self._chunks)
        self._avgdl = (sum(self._doc_lens) / n) if n > 0 else 0.0
        self._idf = {
            term: math.log(1.0 + (n - freq + 0.5) / (freq + 0.5))
            for term, freq in self._df.items()
        }

    def build_index(self, chunks: Sequence[DocumentChunk]) -> None:
        """Index (or re-index) a sequence of DocumentChunks for BM25 scoring."""
        new_chunks = list(chunks)
        new_doc_freqs: list[Counter[str]] = []
        new_doc_lens: list[int] = []
        df: Counter[str] = Counter()

        for chunk in new_chunks:
            tokens = self._chunk_tokens(chunk)
            tf = Counter(tokens)
            new_doc_freqs.append(tf)
            new_doc_lens.append(len(tokens))
            for term in tf:
                df[term] += 1

        self._chunks = new_chunks
        self._doc_freqs = new_doc_freqs
        self._doc_lens = new_doc_lens
        self._df = df
        self._recompute_stats()

    def add_chunks(self, chunks: Sequence[DocumentChunk]) -> None:
        """Incrementally append *chunks* to the BM25 index without re-tokenizing existing chunks."""
        new_items = list(chunks)
        if not new_items:
            return
        for chunk in new_items:
            tokens = self._chunk_tokens(chunk)
            tf = Counter(tokens)
            self._chunks.append(chunk)
            self._doc_freqs.append(tf)
            self._doc_lens.append(len(tokens))
            for term in tf:
                self._df[term] += 1
        self._recompute_stats()

    def remove_document(self, doc_id: str) -> int:
        """Incrementally remove all chunks belonging to *doc_id* without re-tokenizing survivors."""
        if not self._chunks:
            return 0
        kept_chunks: list[DocumentChunk] = []
        kept_tfs: list[Counter[str]] = []
        kept_lens: list[int] = []
        removed = 0

        for chunk, tf, dl in zip(self._chunks, self._doc_freqs, self._doc_lens):
            parent_id = getattr(getattr(chunk, "metadata", None), "parent_document_id", None)
            if parent_id == doc_id:
                removed += 1
                for term in tf:
                    new_count = self._df[term] - 1
                    if new_count <= 0:
                        self._df.pop(term, None)
                    else:
                        self._df[term] = new_count
            else:
                kept_chunks.append(chunk)
                kept_tfs.append(tf)
                kept_lens.append(dl)

        if removed:
            self._chunks = kept_chunks
            self._doc_freqs = kept_tfs
            self._doc_lens = kept_lens
            self._recompute_stats()
        return removed

    async def retrieve(
        self,
        query: str,
        top_k: int = 10,
        language: Optional[str] = None,
        user_id: Optional[str] = None,
    ) -> Sequence[ScoredChunk]:
        """Score indexed chunks against *query* using Okapi BM25."""
        if top_k <= 0:
            raise ValueError("top_k must be positive.")
        if not self._chunks:
            return []

        q_tokens = tokenize_unicode(query)
        if not q_tokens:
            return []

        # Resolve any OOV typo tokens against indexed corpus vocabulary
        resolved_terms: list[tuple[str, float]] = []
        for term in q_tokens:
            if term in self._idf:
                resolved_terms.append((term, 1.0))
            elif len(term) >= 4 and not term.isdigit():
                matched, sim = find_best_vocab_match(term, self._idf, idf_weights=self._idf)
                if matched in self._idf:
                    resolved_terms.append((matched, 0.85 * sim))

        if not resolved_terms:
            return []

        avgdl = self._avgdl if self._avgdl > 0 else 1.0
        scored: list[tuple[float, int]] = []

        for idx, chunk in enumerate(self._chunks):
            if not _chunk_belongs_to_user(chunk, user_id):
                continue
            if language and chunk.metadata.language and chunk.metadata.language != language:
                continue

            tf_map = self._doc_freqs[idx]
            dl = self._doc_lens[idx]
            score = 0.0
            for term, weight in resolved_terms:
                tf = tf_map.get(term, 0)
                if tf == 0:
                    continue
                idf = self._idf.get(term, 0.0)
                denom = tf + self.k1 * (1.0 - self.b + self.b * (dl / avgdl))
                score += weight * idf * ((tf * (self.k1 + 1.0)) / denom)

            if score > 0.0:
                scored.append((score, idx))

        scored.sort(key=lambda item: item[0], reverse=True)
        results: list[ScoredChunk] = []
        for score, idx in scored[:top_k]:
            chunk = self._chunks[idx]
            chunk_id = (
                chunk.metadata.chunk_id
                if getattr(chunk, "metadata", None) and hasattr(chunk.metadata, "chunk_id")
                else getattr(chunk, "chunk_id", f"chunk-{idx}")
            )
            chunk_meta = getattr(chunk, "metadata", None)
            results.append(
                ScoredChunk(
                    chunk_id=chunk_id,
                    text=chunk.text,
                    retrieval_score=round(score, 6),
                    retrieval_method=self.strategy_name,
                    metadata=chunk_meta,
                )
            )
        return results

    async def health_check(self) -> bool:
        return len(self._chunks) > 0
