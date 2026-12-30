"""
SAMVAD Embeddings — Providers

Supports:
  - OpenAICompatibleEmbeddingProvider (Ollama /v1/embeddings, OpenAI, vLLM, etc.)
  - LocalTfidfSVDProvider (ultra-low-RAM deterministic local dense baseline using
    pure NumPy + stdlib Unicode char n-gram TF-IDF with signed CountSketch projection;
    zero scikit-learn/scipy dependency — stays under ~85 MB RSS on 512 MB containers)
"""

from __future__ import annotations

import math
import unicodedata
import zlib
from collections import Counter
from typing import Optional, Sequence

import httpx
import numpy as np

from app.core.errors import ConfigurationError, RetrievalError


def _l2_normalize_rows(matrix: np.ndarray) -> np.ndarray:
    norms = np.linalg.norm(matrix, axis=1, keepdims=True)
    norms = np.where(norms == 0.0, 1.0, norms)
    return (matrix / norms).astype(np.float32)


def _extract_char_wb_ngrams(text: str, min_n: int = 3, max_n: int = 4) -> Counter[str]:
    """
    Extract word-boundary-padded Unicode character n-grams (Indic-script safe).

    Preserves NFC-normalized combining marks (matras/viramas) identically to
    BM25 tokenization without pulling in scikit-learn or allocating dense matrices.
    """
    normalized = unicodedata.normalize("NFC", text or "").lower()
    counts: Counter[str] = Counter()
    for word in normalized.split():
        padded = f" {word} "
        wlen = len(padded)
        if wlen < min_n:
            counts[padded] += 1
            continue
        for n in range(min_n, max_n + 1):
            if wlen >= n:
                for i in range(wlen - n + 1):
                    counts[padded[i : i + n]] += 1
    return counts


class OpenAICompatibleEmbeddingProvider:
    """HTTP embedding provider compatible with OpenAI, Ollama, and vLLM `/embeddings`."""

    def __init__(
        self,
        *,
        model_name: str,
        base_url: str = "http://localhost:11434/v1",
        api_key: Optional[str] = None,
        dimension: int = 0,
        timeout_seconds: float = 15.0,
    ) -> None:
        if not model_name:
            raise ConfigurationError("EMBEDDING_MODEL is required for OpenAI-compatible embeddings.")
        self.model_name = model_name
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.dimension = dimension
        self.timeout_seconds = timeout_seconds

    def _headers(self) -> dict[str, str]:
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        return headers

    async def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dimension), dtype=np.float32)
        try:
            async with httpx.AsyncClient(timeout=self.timeout_seconds) as client:
                resp = await client.post(
                    f"{self.base_url}/embeddings",
                    headers=self._headers(),
                    json={"model": self.model_name, "input": list(texts)},
                )
                resp.raise_for_status()
                payload = resp.json()
        except Exception as exc:
            raise RetrievalError(f"Embedding request failed: {exc}") from exc

        data = sorted(payload["data"], key=lambda item: item["index"])
        vectors = np.asarray([item["embedding"] for item in data], dtype=np.float32)
        if vectors.ndim != 2 or vectors.shape[0] != len(texts):
            raise RetrievalError("Unexpected embedding response shape.")
        self.dimension = int(vectors.shape[1])
        return _l2_normalize_rows(vectors)

    async def embed_query(self, text: str) -> np.ndarray:
        matrix = await self.embed_documents([text])
        return matrix[0]

    async def health_check(self) -> bool:
        try:
            async with httpx.AsyncClient(timeout=3.0) as client:
                resp = await client.get(f"{self.base_url}/models", headers=self._headers())
                return resp.status_code < 500
        except Exception:
            return False


class LocalTfidfSVDProvider:
    """
    Deterministic, zero-API, ultra-low-memory local dense embedding baseline.

    Computes smoothed Unicode char n-gram (3-4) TF-IDF weights mapped into a
    fixed `target_dimension` vector via deterministic signed CountSketch hashing
    (Johnson-Lindenstrauss cosine-preserving projection). Uses ~16 KB for IDF
    state instead of ~135+ MB for scikit-learn + float64 TruncatedSVD workspaces,
    preventing OOM restarts on 512 MB free-tier containers.
    """

    _IDF_BUCKETS = 4096

    def __init__(self, target_dimension: int = 128) -> None:
        if target_dimension <= 0:
            raise ValueError("target_dimension must be positive.")
        self.model_name = f"local-tfidf-svd-{target_dimension}"
        self._target_dimension = target_dimension
        self.dimension = target_dimension
        self._idf: np.ndarray = np.ones(self._IDF_BUCKETS, dtype=np.float32)
        self._is_fitted = False

    def _hash_ngram(self, gram: str) -> tuple[int, int, float]:
        """Return (idf_bucket, target_dim_bucket, sign) deterministically across runs."""
        raw = gram.encode("utf-8")
        h1 = zlib.crc32(raw) & 0xFFFFFFFF
        h2 = zlib.adler32(raw) & 0xFFFFFFFF
        idf_idx = h1 & (self._IDF_BUCKETS - 1)
        dim_idx = (h2 ^ (h1 >> 11)) % self._target_dimension
        sign = 1.0 if ((h1 >> 16) & 1) == 0 else -1.0
        return idf_idx, dim_idx, sign

    def _project_counts(self, counts: Counter[str], idf: np.ndarray) -> np.ndarray:
        vec = np.zeros(self._target_dimension, dtype=np.float32)
        for gram, freq in counts.items():
            idf_idx, dim_idx, sign = self._hash_ngram(gram)
            tf = 1.0 + math.log(freq)
            vec[dim_idx] += sign * tf * float(idf[idf_idx])
        return vec

    def _fit_transform_internal(self, texts: Sequence[str]) -> np.ndarray:
        n_docs = len(texts)
        if n_docs == 0:
            self._is_fitted = False
            return np.zeros((0, self.dimension), dtype=np.float32)

        # Two-pass streaming keeps peak RAM O(1) per document (never caches all
        # n-gram Counter dicts simultaneously — safe for thousands of chunks on 512 MB).
        self.fit(texts)

        out = np.zeros((n_docs, self._target_dimension), dtype=np.float32)
        for row_idx, text in enumerate(texts):
            out[row_idx] = self._project_counts(_extract_char_wb_ngrams(text), self._idf)
        return _l2_normalize_rows(out)

    def fit(self, texts: Sequence[str]) -> None:
        if not texts:
            self._is_fitted = False
            return
        n_docs = len(texts)
        df_counts = np.zeros(self._IDF_BUCKETS, dtype=np.int32)
        for text in texts:
            counts = _extract_char_wb_ngrams(text)
            seen_buckets: set[int] = set()
            for gram in counts:
                seen_buckets.add((zlib.crc32(gram.encode("utf-8")) & 0xFFFFFFFF) & (self._IDF_BUCKETS - 1))
            for b in seen_buckets:
                df_counts[b] += 1
        self._idf = (
            np.log((1.0 + n_docs) / (1.0 + df_counts.astype(np.float32))) + 1.0
        ).astype(np.float32)
        self.dimension = self._target_dimension
        self._is_fitted = True

    def fit_and_transform(self, texts: Sequence[str]) -> np.ndarray:
        return self._fit_transform_internal(texts)

    async def embed_documents(self, texts: Sequence[str]) -> np.ndarray:
        if not texts:
            return np.zeros((0, self.dimension), dtype=np.float32)
        if not self._is_fitted:
            return self._fit_transform_internal(texts)
        out = np.zeros((len(texts), self._target_dimension), dtype=np.float32)
        for row_idx, text in enumerate(texts):
            out[row_idx] = self._project_counts(_extract_char_wb_ngrams(text), self._idf)
        return _l2_normalize_rows(out)

    async def embed_query(self, text: str) -> np.ndarray:
        if not self._is_fitted:
            raise RetrievalError("LocalTfidfSVDProvider has not been fit on any corpus.")
        matrix = await self.embed_documents([text])
        return matrix[0]

    async def health_check(self) -> bool:
        return self._is_fitted
