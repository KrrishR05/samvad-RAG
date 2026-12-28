"""
SAMVAD API — Query Routes

Text-based query endpoint.
"""

from __future__ import annotations

import ipaddress
import json
import socket
from typing import Optional
from urllib.parse import urlparse

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.api.routes_documents import (
    get_optional_authenticated_user_id,
    get_request_user_id,
    require_authenticated_user_id,
)
from app.api.usage_limiter import (
    build_usage_subject,
    extract_byok_overrides,
    get_guest_client_key,
    get_usage_limiter,
    is_explicit_logout_request,
)
from app.core.config import get_settings
from app.core.logging import current_request_id, sanitize_request_id
from app.generation.generator import (
    GeminiGenerator,
    create_generator_from_override,
)
from app.pipeline.orchestrator import get_orchestrator
from app.schemas.request import QueryRequest
from app.schemas.response import QueryResponse

router = APIRouter(prefix="/api/v1", tags=["query"])


class ByokVerifyRequest(BaseModel):
    provider: str = Field(..., min_length=1)
    api_key: Optional[str] = Field(default="")
    model: Optional[str] = Field(default="")
    base_url: Optional[str] = Field(default="")
    sarvam_api_key: Optional[str] = Field(default="")


def _validate_byok_base_url_for_prod(base_url: str) -> None:
    """Block loopback, private, link-local, and cloud-metadata targets in production (SSRF guard)."""
    parsed = urlparse(base_url)
    if parsed.scheme not in ("https", "http"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Base URL must use http:// or https://.",
        )
    hostname = (parsed.hostname or "").strip().lower()
    if not hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Invalid Base URL hostname.",
        )
    if hostname in ("localhost", "metadata.google.internal") or hostname.endswith(".local"):
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Private or local Base URLs are not allowed in production.",
        )
    try:
        infos = socket.getaddrinfo(hostname, None)
    except socket.gaierror as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Could not resolve Base URL hostname.",
        ) from exc
    for info in infos:
        raw_ip = info[4][0]
        try:
            ip = ipaddress.ip_address(raw_ip)
        except ValueError:
            continue
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
            or ip.is_reserved
            or ip.is_unspecified
        ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Private, loopback, or metadata IP addresses are not allowed in production.",
            )


def build_validated_byok_generator(
    settings,
    *,
    provider: str,
    api_key: Optional[str] = None,
    model: str = "",
    base_url: str = "",
):
    """Build a per-request BYOK generator and enforce scheme + production SSRF checks."""
    gen = create_generator_from_override(
        settings,
        provider=provider,
        api_key=api_key,
        model=model or "",
        base_url=base_url or "",
    )
    if gen is None:
        return None
    parsed = urlparse(gen.base_url)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Base URL must be a valid http:// or https:// URL.",
        )
    if settings.environment.value == "production":
        _validate_byok_base_url_for_prod(gen.base_url)
    return gen


def _extract_model_ids(payload: object) -> list[str]:
    """Extract model IDs from an OpenAI-compatible `/models` JSON response."""
    if not isinstance(payload, dict):
        return []
    raw_list = payload.get("data")
    if not isinstance(raw_list, list):
        return []
    ids: list[str] = []
    for entry in raw_list:
        if isinstance(entry, dict) and isinstance(entry.get("id"), str):
            ids.append(entry["id"].strip())
    return ids


def _model_matches_list(provider: str, target_model: str, available_models: list[str]) -> bool:
    """Return True when target_model is present in the provider's returned model list."""
    target = target_model.strip().lower()
    available_lower = {m.lower() for m in available_models if m}
    if target in available_lower:
        return True
    if provider == "ollama" and ":" not in target and f"{target}:latest" in available_lower:
        return True
    return False


async def _verify_sarvam_key(client: httpx.AsyncClient, sarvam_key: str) -> None:
    """Zero-credit Sarvam AI authentication check using the read-only dictionary list endpoint."""
    try:
        resp = await client.get(
            "https://api.sarvam.ai/text-to-speech/pronunciation-dictionary",
            headers={"api-subscription-key": sarvam_key},
        )
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Could not reach Sarvam AI endpoint ({exc}). Please try again.",
        ) from exc

    if resp.status_code in (401, 403):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Sarvam AI API key. Please check your subscription key.",
        )
    if resp.status_code == 429:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Sarvam AI key was recognized, but rate limit or quota is exceeded right now.",
        )
    if resp.status_code >= 400:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Sarvam AI returned HTTP {resp.status_code}. Please verify your API key.",
        )


@router.post(
    "/byok/verify",
    summary="Verify a user's BYOK LLM provider, API key, model, and optional Sarvam key before saving",
)
async def verify_byok_credentials(
    payload: ByokVerifyRequest,
    _auth_user_id: str = Depends(require_authenticated_user_id),
) -> dict[str, object]:
    """Perform a lightweight credential, model & reachability check without persisting anything."""
    settings = get_settings()
    clean_provider = (payload.provider or "").strip().lower()
    clean_sarvam_key = (payload.sarvam_api_key or "").strip()

    if clean_provider == "default":
        if not clean_sarvam_key:
            return {
                "valid": True,
                "provider": "default",
                "model": "",
                "sarvam_valid": None,
                "message": "Using SAMVAD Free tier defaults.",
            }
        async with httpx.AsyncClient(timeout=10.0) as client:
            await _verify_sarvam_key(client, clean_sarvam_key)
        return {
            "valid": True,
            "provider": "default",
            "model": "",
            "sarvam_valid": True,
            "message": "Verified Sarvam AI voice key. Using SAMVAD Free tier for LLM.",
        }

    gen = build_validated_byok_generator(
        settings,
        provider=payload.provider,
        api_key=payload.api_key,
        model=payload.model or "",
        base_url=payload.base_url or "",
    )
    if gen is None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Provider, API key (when required), and model name must all be filled.",
        )

    try:
        async with httpx.AsyncClient(timeout=10.0) as client:
            if isinstance(gen, GeminiGenerator):
                resp = await client.get(
                    f"{gen.base_url}/models/{gen.model_name}",
                    headers={"x-goog-api-key": gen.api_key},
                )
            else:
                headers = {"Content-Type": "application/json"}
                if gen.api_key:
                    headers["Authorization"] = f"Bearer {gen.api_key}"
                resp = await client.get(f"{gen.base_url}/models", headers=headers)

            if resp.status_code in (401, 403):
                raise HTTPException(
                    status_code=status.HTTP_401_UNAUTHORIZED,
                    detail=f"Invalid API key for '{gen.provider_name}'. Please verify you copied the right key.",
                )
            if resp.status_code == 429:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=f"API key for '{gen.provider_name}' was recognized, but rate limit or quota is exhausted (HTTP 429).",
                )
            if resp.status_code == 404:
                if isinstance(gen, GeminiGenerator):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=f"Model '{gen.model_name}' was not found on Google Gemini.",
                    )
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Models endpoint not found at '{gen.base_url}/models' (HTTP 404). Make sure Base URL ends with /v1.",
                )
            if resp.status_code >= 400:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Provider '{gen.provider_name}' returned HTTP {resp.status_code}. Check your key, Base URL, and model.",
                )

            if not isinstance(gen, GeminiGenerator):
                try:
                    model_ids = _extract_model_ids(resp.json())
                except ValueError:
                    model_ids = []
                if model_ids and not _model_matches_list(gen.provider_name, gen.model_name, model_ids):
                    raise HTTPException(
                        status_code=status.HTTP_400_BAD_REQUEST,
                        detail=(
                            f"Connected to '{gen.provider_name}', but model '{gen.model_name}' "
                            "is not available for this key/endpoint."
                        ),
                    )

            sarvam_valid: Optional[bool] = None
            if clean_sarvam_key:
                await _verify_sarvam_key(client, clean_sarvam_key)
                sarvam_valid = True
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Could not reach {gen.provider_name} endpoint ({exc}). Verify Base URL and network access.",
        ) from exc

    msg = f"Verified connection to {gen.provider_name} ({gen.model_name})."
    if sarvam_valid:
        msg += " Sarvam AI voice key also verified."
    return {
        "valid": True,
        "provider": gen.provider_name,
        "model": gen.model_name,
        "sarvam_valid": sarvam_valid,
        "message": msg,
    }


@router.post(
    "/query",
    response_model=QueryResponse,
    summary="Submit a text query",
)
async def submit_query(
    request: Request,
    response: Response,
    body: QueryRequest,
    user_id: str = Depends(get_request_user_id),
    auth_user_id: Optional[str] = Depends(get_optional_authenticated_user_id),
) -> QueryResponse:
    """
    Submit a natural-language text query to the SAMVAD pipeline.

    Runs validation, query analysis, configured retrieval, optional reranking,
    and LLM answer generation with inline source citations when configured.
    """
    rid = (
        sanitize_request_id(body.request_id)
        if body.request_id
        else getattr(request.state, "request_id", None) or sanitize_request_id(None)
    )
    token = current_request_id.set(rid)
    try:
        settings = get_settings()
        if auth_user_id:
            llm_override, _ = extract_byok_overrides(request)
            gen_override = (
                build_validated_byok_generator(settings, **llm_override)
                if llm_override
                else None
            )
            get_usage_limiter().check_and_consume(
                "text",
                build_usage_subject(request, user_id),
                has_byok=gen_override is not None,
                settings=settings,
                request_id=rid,
            )
        else:
            gen_override = None
            remaining = get_usage_limiter().check_and_consume_guest(
                get_guest_client_key(request),
                explicitly_logged_out=is_explicit_logout_request(request),
                settings=settings,
                request_id=rid,
            )
            response.headers["X-Guest-Queries-Remaining"] = str(remaining)
        orchestrator = get_orchestrator()
        return await orchestrator.run_text_query(
            query=body.query,
            request_id=rid,
            language=body.language,
            retriever_strategy=body.retriever_strategy,
            top_k=body.top_k,
            user_id=user_id,
            history=body.history,
            generator_override=gen_override,
        )
    finally:
        current_request_id.reset(token)


@router.post(
    "/query/stream",
    summary="Submit a query with Server-Sent Events (SSE) stage-by-stage streaming",
)
async def stream_query(
    request: Request,
    body: QueryRequest,
    user_id: str = Depends(get_request_user_id),
    auth_user_id: Optional[str] = Depends(get_optional_authenticated_user_id),
) -> StreamingResponse:
    """
    Stream query pipeline execution progress in real time via Server-Sent Events (SSE) (Phase 5 — M5.3).
    Emits stage_start, stage_complete, and final complete response events.
    """
    rid = (
        sanitize_request_id(body.request_id)
        if body.request_id
        else getattr(request.state, "request_id", None) or sanitize_request_id(None)
    )
    settings = get_settings()
    guest_remaining: Optional[int] = None
    if auth_user_id:
        llm_override, _ = extract_byok_overrides(request)
        gen_override = (
            build_validated_byok_generator(settings, **llm_override)
            if llm_override
            else None
        )
        get_usage_limiter().check_and_consume(
            "text",
            build_usage_subject(request, user_id),
            has_byok=gen_override is not None,
            settings=settings,
            request_id=rid,
        )
    else:
        gen_override = None
        guest_remaining = get_usage_limiter().check_and_consume_guest(
            get_guest_client_key(request),
            explicitly_logged_out=is_explicit_logout_request(request),
            settings=settings,
            request_id=rid,
        )

    async def event_generator():
        token = current_request_id.set(rid)
        try:
            orchestrator = get_orchestrator()
            async for evt in orchestrator.stream_text_query(
                query=body.query,
                request_id=rid,
                language=body.language,
                retriever_strategy=body.retriever_strategy,
                top_k=body.top_k,
                user_id=user_id,
                history=body.history,
                generator_override=gen_override,
            ):
                event_name = evt.get("event", "message")
                data_str = json.dumps(evt, ensure_ascii=False)
                yield f"event: {event_name}\ndata: {data_str}\n\n"
        finally:
            current_request_id.reset(token)

    stream_headers = {
        "Cache-Control": "no-cache",
        "Connection": "keep-alive",
        "X-Accel-Buffering": "no",
        "X-Request-ID": rid,
    }
    if guest_remaining is not None:
        stream_headers["X-Guest-Queries-Remaining"] = str(guest_remaining)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers=stream_headers,
    )
