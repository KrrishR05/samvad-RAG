"""
SAMVAD API — Voice Routes

Voice query endpoint (accepts audio upload).
"""

from __future__ import annotations

import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, File, Form, Request, Response, UploadFile
from pydantic import BaseModel, Field

from app.api.routes_documents import (
    get_optional_authenticated_user_id,
    get_request_user_id,
)
from app.api.usage_limiter import (
    EXPLICIT_LOGOUT_MESSAGE,
    build_usage_subject,
    extract_byok_overrides,
    get_guest_client_key,
    get_usage_limiter,
    is_explicit_logout_request,
)
from app.core.config import get_settings
from app.core.errors import AuthenticationRequiredError
from app.core.logging import current_request_id, sanitize_request_id
from app.core.upload_validation import read_validated_audio_upload
from app.api.routes_query import build_validated_byok_generator
from app.pipeline.orchestrator import get_orchestrator
from app.schemas.response import QueryResponse
from app.speech.provider import SarvamSpeechProvider
from app.speech.tts import SarvamTTSProvider

router = APIRouter(prefix="/api/v1", tags=["voice"])


class SpeakRequest(BaseModel):
    text: str = Field(..., min_length=1, max_length=50000, description="Answer text to convert to speech")
    language: Optional[str] = Field(default=None, description="Language code (e.g. hi, en, ta)")
    speaker: Optional[str] = Field(default=None, description="Sarvam speaker name")


@router.post(
    "/voice/speak",
    summary="Synthesize speech audio from text (TTS via Sarvam Bulbul v3)",
)
async def speak_text(
    request: Request,
    payload: SpeakRequest,
    user_id: str = Depends(get_request_user_id),
    auth_user_id: Optional[str] = Depends(get_optional_authenticated_user_id),
) -> Response:
    """Convert text into natural speech audio using Sarvam AI Bulbul v3."""
    settings = get_settings()
    if auth_user_id:
        _, sarvam_override = extract_byok_overrides(request)
    else:
        sarvam_override = None
        if is_explicit_logout_request(request):
            raise AuthenticationRequiredError(EXPLICIT_LOGOUT_MESSAGE)
    get_usage_limiter().check_and_consume(
        "voice",
        build_usage_subject(request, user_id),
        has_byok=bool(sarvam_override),
        settings=settings,
        request_id=getattr(request.state, "request_id", None),
    )
    tts = SarvamTTSProvider(api_key=sarvam_override)
    audio_bytes = await asyncio.to_thread(
        tts.synthesize,
        text=payload.text,
        language=payload.language,
        speaker=payload.speaker,
    )
    return Response(
        content=audio_bytes,
        media_type="audio/mpeg",
        headers={"Content-Disposition": "inline; filename=speech.mp3"},
    )


@router.post(
    "/voice/query",
    response_model=QueryResponse,
    summary="Submit a voice query",
)
async def submit_voice_query(
    request: Request,
    response: Response,
    audio: UploadFile = File(..., description="Audio file (WAV/WebM/OGG/MP3/FLAC/M4A)"),
    request_id: Optional[str] = Form(default=None),
    language: Optional[str] = Form(default=None),
    retriever_strategy: Optional[str] = Form(default=None),
    top_k: Optional[int] = Form(default=None),
    user_id: str = Depends(get_request_user_id),
    auth_user_id: Optional[str] = Depends(get_optional_authenticated_user_id),
) -> QueryResponse:
    """
    Submit an audio recording to the SAMVAD voice pipeline.

    Validates audio upload size and format, executes transcription via the
    configured SpeechService, and runs retrieval and evidence grounding.
    """
    rid = (
        sanitize_request_id(request_id)
        if request_id
        else getattr(request.state, "request_id", None) or sanitize_request_id(None)
    )
    token = current_request_id.set(rid)
    try:
        settings = get_settings()
        audio_bytes = await read_validated_audio_upload(
            upload=audio,
            max_bytes=settings.max_audio_upload_bytes,
            request_id=rid,
        )
        if auth_user_id:
            llm_override, sarvam_override = extract_byok_overrides(request)
            gen_override = (
                build_validated_byok_generator(settings, **llm_override)
                if llm_override
                else None
            )
            speech_override = (
                SarvamSpeechProvider(api_key=sarvam_override) if sarvam_override else None
            )
            get_usage_limiter().check_and_consume(
                "voice",
                build_usage_subject(request, user_id),
                has_byok=speech_override is not None,
                settings=settings,
                request_id=rid,
            )
        else:
            gen_override = None
            speech_override = None
            remaining = get_usage_limiter().check_and_consume_guest(
                get_guest_client_key(request),
                explicitly_logged_out=is_explicit_logout_request(request),
                settings=settings,
                request_id=rid,
            )
            response.headers["X-Guest-Queries-Remaining"] = str(remaining)
        orchestrator = get_orchestrator()
        return await orchestrator.run_voice_query(
            audio_data=audio_bytes,
            request_id=rid,
            language=language,
            retriever_strategy=retriever_strategy,
            top_k=top_k,
            user_id=user_id,
            generator_override=gen_override,
            speech_service_override=speech_override,
        )
    finally:
        current_request_id.reset(token)
