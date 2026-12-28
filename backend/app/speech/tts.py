"""
SAMVAD Text-to-Speech (TTS) Service

Powered by Sarvam AI Bulbul (v3).
Converts answer texts into high-quality Indic speech audio.
"""

from __future__ import annotations

import base64
from collections import OrderedDict
from concurrent.futures import ThreadPoolExecutor
import hashlib
import re
import threading
from typing import Any, Optional

from app.core.config import get_settings
from app.core.errors import ConfigurationError, SpeechProcessingError

# Reuse SarvamAI SDK HTTP clients per API key (bounded LRU to avoid retaining unlimited BYOK keys)
_CLIENT_CACHE_LOCK = threading.Lock()
_CLIENT_CACHE: "OrderedDict[str, Any]" = OrderedDict()
_MAX_CLIENT_CACHE_ITEMS = 16

# Bounded LRU cache for synthesized MP3 bytes (instant repeat playback)
_AUDIO_CACHE_LOCK = threading.Lock()
_AUDIO_CACHE: "OrderedDict[str, bytes]" = OrderedDict()
_MAX_AUDIO_CACHE_ITEMS = 64


def _get_sarvam_client(api_key: str) -> Any:
    key_id = hashlib.sha256(api_key.encode("utf-8")).hexdigest()
    with _CLIENT_CACHE_LOCK:
        client = _CLIENT_CACHE.get(key_id)
        if client is not None:
            _CLIENT_CACHE.move_to_end(key_id)
            return client
        from sarvamai import SarvamAI

        client = SarvamAI(api_subscription_key=api_key)
        _CLIENT_CACHE[key_id] = client
        _CLIENT_CACHE.move_to_end(key_id)
        while len(_CLIENT_CACHE) > _MAX_CLIENT_CACHE_ITEMS:
            _CLIENT_CACHE.popitem(last=False)
        return client


def _get_cached_audio(cache_key: str) -> Optional[bytes]:
    with _AUDIO_CACHE_LOCK:
        audio = _AUDIO_CACHE.get(cache_key)
        if audio is not None:
            _AUDIO_CACHE.move_to_end(cache_key)
        return audio


def _put_cached_audio(cache_key: str, audio: bytes) -> None:
    # Skip caching unusually large single MP3 blobs (> 2 MB)
    if len(audio) > 2 * 1024 * 1024:
        return
    with _AUDIO_CACHE_LOCK:
        _AUDIO_CACHE[cache_key] = audio
        _AUDIO_CACHE.move_to_end(cache_key)
        while len(_AUDIO_CACHE) > _MAX_AUDIO_CACHE_ITEMS:
            _AUDIO_CACHE.popitem(last=False)

# Default speaker per language for bulbul:v3
DEFAULT_SPEAKERS: dict[str, str] = {
    "hi-IN": "aditya",
    "en-IN": "aditya",
    "ta-IN": "gokul",
    "te-IN": "kavitha",
    "bn-IN": "aditya",
    "mr-IN": "soham",
    "kn-IN": "kavitha",
    "gu-IN": "aditya",
    "pa-IN": "aditya",
}

LANG_MAP: dict[str, str] = {
    "hi": "hi-IN",
    "en": "en-IN",
    "ta": "ta-IN",
    "te": "te-IN",
    "bn": "bn-IN",
    "mr": "mr-IN",
    "kn": "kn-IN",
    "gu": "gu-IN",
    "pa": "pa-IN",
}


def _split_text_into_chunks(text: str, max_chars: int = 2000) -> list[str]:
    """Split text into natural segments under the max_chars limit (preserving sentence structure)."""
    text = text.strip()
    if not text:
        return []
    if len(text) <= max_chars:
        return [text]

    chunks: list[str] = []
    # Split by double newline or single newline first
    paragraphs = re.split(r"\n+", text)
    current_chunk: list[str] = []
    current_len = 0

    for para in paragraphs:
        para = para.strip()
        if not para:
            continue
        if len(para) > max_chars:
            # Paragraph exceeds limit: split by sentences
            sentences = re.split(r"(?<=[.!?।])\s+", para)
            for s in sentences:
                s = s.strip()
                if not s:
                    continue
                if current_len + len(s) + 1 > max_chars:
                    if current_chunk:
                        chunks.append(" ".join(current_chunk))
                        current_chunk = []
                        current_len = 0
                if len(s) > max_chars:
                    # Very long sentence without punctuation: split by words
                    words = s.split(" ")
                    for w in words:
                        if current_len + len(w) + 1 > max_chars:
                            if current_chunk:
                                chunks.append(" ".join(current_chunk))
                                current_chunk = []
                                current_len = 0
                        current_chunk.append(w)
                        current_len += len(w) + 1
                else:
                    current_chunk.append(s)
                    current_len += len(s) + 1
        else:
            if current_len + len(para) + 1 > max_chars:
                if current_chunk:
                    chunks.append(" ".join(current_chunk))
                    current_chunk = []
                    current_len = 0
            current_chunk.append(para)
            current_len += len(para) + 1

    if current_chunk:
        chunks.append(" ".join(current_chunk))

    return chunks


def _normalize_bilingual_brand_name(text: str, language: Optional[str] = None) -> str:
    """
    Collapse adjacent English/Hindi brand pairs so TTS says SAMVAD only once.
    Examples: "SAMVAD (संवाद)", "SAMVAD | संवाद", "संवाद (SAMVAD)", "SAMVAD संवाद".
    """
    replacement = "संवाद" if (language or "").lower().startswith("hi") else "SAMVAD"
    sep = r"(?:\s*[|/\-–—·]?\s*)"
    patterns = (
        rf"\bsamvad\s*[\(\[]\s*संवाद\s*[\)\]]",
        rf"संवाद\s*[\(\[]\s*samvad\s*[\)\]]",
        rf"\bsamvad{sep}संवाद",
        rf"संवाद{sep}samvad\b",
    )
    out = text
    for pat in patterns:
        out = re.sub(pat, replacement, out, flags=re.IGNORECASE)
    return out


class SarvamTTSProvider:
    """Sarvam AI Text-to-Speech provider using Bulbul v3."""

    def __init__(
        self,
        api_key: Optional[str] = None,
        model_name: str = "bulbul:v3",
    ) -> None:
        settings = get_settings()
        self.api_key = api_key or settings.sarvam_api_key
        if not self.api_key:
            raise ConfigurationError("SARVAM_API_KEY is required for Sarvam TTS.")
        self.model_name = model_name

    def synthesize(
        self,
        text: str,
        language: Optional[str] = None,
        speaker: Optional[str] = None,
    ) -> bytes:
        """
        Synthesize text into MP3 audio bytes.
        Handles full responses cleanly, splitting into chunks if text exceeds model limits.
        """
        if not text.strip():
            raise SpeechProcessingError("Text cannot be empty for speech synthesis.")

        # Clean citations like [1], [2], [1, 2] and Markdown formatting before speaking
        clean_text = re.sub(r"\[\s*\d+(?:\s*,\s*\d+)*\s*\]", "", text)
        clean_text = clean_text.replace("•", ", ")
        clean_text = re.sub(r"[*#`_~>]", " ", clean_text)
        clean_text = re.sub(r"https?://\S+", "", clean_text)
        clean_text = _normalize_bilingual_brand_name(clean_text, language=language)
        clean_text = re.sub(r"\s+", " ", clean_text).strip()

        if not clean_text:
            raise SpeechProcessingError("Text contained no speakable content after normalization.")

        lang_code = LANG_MAP.get(
            language or "",
            "hi-IN" if any("\u0900" <= c <= "\u097F" for c in clean_text) else "en-IN",
        )
        selected_speaker = speaker or DEFAULT_SPEAKERS.get(lang_code, "aditya")

        # Build cache key from normalized text + voice settings
        key_hash = hashlib.sha256(self.api_key.encode("utf-8")).hexdigest()[:12]
        cache_key = hashlib.sha256(
            f"{key_hash}|{self.model_name}|{lang_code}|{selected_speaker}|{clean_text}".encode("utf-8")
        ).hexdigest()
        cached_audio = _get_cached_audio(cache_key)
        if cached_audio is not None:
            return cached_audio

        # Split long responses into smaller ~900-char chunks so Sarvam synthesizes them in parallel
        chunks = _split_text_into_chunks(clean_text, max_chars=900)

        try:
            client = _get_sarvam_client(self.api_key)

            def _convert_chunk(chunk_text: str) -> bytes:
                resp = client.text_to_speech.convert(
                    text=chunk_text,
                    language_code=lang_code,
                    speaker=selected_speaker,
                    model=self.model_name,
                    output_audio_codec="mp3",
                )
                if resp.audios:
                    return base64.b64decode(resp.audios[0])
                return b""

            if len(chunks) == 1:
                audio_segments = [_convert_chunk(chunks[0])]
            else:
                with ThreadPoolExecutor(max_workers=min(4, len(chunks))) as pool:
                    audio_segments = list(pool.map(_convert_chunk, chunks))

            audio_segments = [seg for seg in audio_segments if seg]
            if not audio_segments:
                raise SpeechProcessingError("No audio data returned by Sarvam TTS.")

            # Concat MP3 stream frames directly in exact chunk order
            combined = b"".join(audio_segments)
            _put_cached_audio(cache_key, combined)
            return combined
        except Exception as exc:
            raise SpeechProcessingError(f"Sarvam TTS synthesis failed: {exc}") from exc
