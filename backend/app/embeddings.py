"""Local Hugging Face embeddings (sentence-transformers) and exact NumPy cosine retrieval.

No FAISS, Chroma, pgvector, or external vector database is used.
"""

import hashlib
import os
import re
import threading
import time
from typing import Optional

import numpy as np

from app.config import settings

_MODEL_SINGLETON = None
_MODEL_LOCK = threading.Lock()
_EMBEDDING_STATUS = "idle"
_ORG_INDEX_CACHE: dict[str, tuple[list[dict], float]] = {}
_ORG_CACHE_TTL_SECONDS = 30.0

# Used only in offline unit tests (EMBEDDING_BACKEND=hash_test) so pytest needs no model weights.
HASH_DIM = 384


def _tokenize(text: str) -> list[str]:
    return re.findall(r"[a-z0-9]+", (text or "").lower())


def _hash_embed(texts: list[str]) -> list[list[float]]:
    """Deterministic local n-gram feature-hashing embedder for fast offline pytest runs."""
    vectors: list[list[float]] = []
    for text in texts:
        vec = np.zeros(HASH_DIM, dtype=np.float32)
        tokens = _tokenize(text)
        # Unigrams + bigrams for strong lexical & phrase matching in deterministic tests
        features = list(tokens) + [f"{tokens[i]}_{tokens[i+1]}" for i in range(len(tokens) - 1)]
        for feat in features:
            h = int(hashlib.md5(feat.encode("utf-8")).hexdigest()[:8], 16)
            idx = h % HASH_DIM
            sign = 1.0 if (h & 1) == 0 else -1.0
            vec[idx] += sign
        norm = float(np.linalg.norm(vec))
        if norm > 0:
            vec /= norm
        vectors.append(vec.tolist())
    return vectors


def get_embedding_status() -> str:
    backend = os.getenv("EMBEDDING_BACKEND", "sentence_transformers").strip().lower()
    if backend == "hash_test":
        return "hash_test"
    if _MODEL_SINGLETON is not None:
        return "ready"
    return _EMBEDDING_STATUS


def _get_st_model():
    global _MODEL_SINGLETON, _EMBEDDING_STATUS
    if _MODEL_SINGLETON is not None:
        return _MODEL_SINGLETON
    with _MODEL_LOCK:
        if _MODEL_SINGLETON is None:
            _EMBEDDING_STATUS = "warming"
            try:
                from sentence_transformers import SentenceTransformer

                device = os.getenv("EMBEDDING_DEVICE", "cpu")
                _MODEL_SINGLETON = SentenceTransformer(settings.EMBEDDING_MODEL, device=device)
                _EMBEDDING_STATUS = "ready"
            except ImportError:
                _EMBEDDING_STATUS = "hash_test"
                raise
            except Exception:
                _EMBEDDING_STATUS = "error"
                raise
    return _MODEL_SINGLETON


def start_embedding_warmup() -> None:
    """Warm up the sentence-transformer model in a daemon thread on app startup."""
    backend = os.getenv("EMBEDDING_BACKEND", "sentence_transformers").strip().lower()
    if backend == "hash_test" or _MODEL_SINGLETON is not None:
        return

    def _warm():
        try:
            _get_st_model()
        except Exception:
            pass

    t = threading.Thread(target=_warm, name="embedding-warmup", daemon=True)
    t.start()


def embed_texts(texts: list[str]) -> list[list[float]]:
    """Embed a batch of strings locally using sentence-transformers (or hash_test in offline tests)."""
    if not texts:
        return []
    backend = os.getenv("EMBEDDING_BACKEND", "sentence_transformers").strip().lower()
    if backend == "hash_test":
        return _hash_embed(texts)
    try:
        model = _get_st_model()
        arr = model.encode(texts, normalize_embeddings=True, show_progress_bar=False)
        return [row.astype(np.float32).tolist() for row in arr]
    except ImportError:
        # Clean fallback if sentence-transformers isn't installed in a minimal test environment
        return _hash_embed(texts)


def embed_query(text: str) -> list[float]:
    return embed_texts([text])[0]


def cosine_top_k(
    query_vec: list[float],
    passages: list[dict],
    top_k: int = 5,
    min_score: float = 0.0,
) -> list[dict]:
    """Rank passages by exact NumPy cosine similarity against query_vec."""
    valid = [p for p in passages if p.get("embedding")]
    if not valid:
        return []

    q = np.asarray(query_vec, dtype=np.float32)
    q_norm = float(np.linalg.norm(q))
    if q_norm == 0.0:
        return []
    q = q / q_norm

    mat = np.asarray([p["embedding"] for p in valid], dtype=np.float32)
    norms = np.linalg.norm(mat, axis=1, keepdims=True)
    norms[norms == 0.0] = 1.0
    mat = mat / norms

    scores = mat @ q
    order = np.argsort(scores)[::-1]

    results: list[dict] = []
    for idx in order[:top_k]:
        score = float(scores[idx])
        if score < min_score:
            continue
        item = dict(valid[idx])
        item["similarity_score"] = round(score, 4)
        results.append(item)
    return results


def invalidate_org_cache(org_id: str) -> None:
    _ORG_INDEX_CACHE.pop(org_id, None)


def get_cached_org_passages(org_id: str, loader_fn, force_refresh: bool = False) -> list[dict]:
    """Return in-memory active passages + embeddings for org_id with a short TTL."""
    now = time.monotonic()
    entry = _ORG_INDEX_CACHE.get(org_id)
    if force_refresh or entry is None or (now - entry[1]) > _ORG_CACHE_TTL_SECONDS:
        passages = loader_fn(org_id)
        _ORG_INDEX_CACHE[org_id] = (passages, now)
        return passages
    return entry[0]
