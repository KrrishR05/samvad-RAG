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
from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from app.api.routes_documents import get_request_user_id
from app.api.usage_limiter import (
    build_usage_subject,
    extract_byok_overrides,
    get_usage_limiter,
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


@router.post(
    "/byok/verify",
    summary="Verify a user's BYOK LLM provider, API key, and model before saving",
)
async def verify_byok_credentials(payload: ByokVerifyRequest) -> dict[str, object]:
    """Perform a lightweight credential & reachability check without persisting anything."""
    settings = get_settings()
    gen = create_generator_from_override(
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

    if settings.environment.value == "production":
        _validate_byok_base_url_for_prod(gen.base_url)

    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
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
            if resp.status_code == 404 and isinstance(gen, GeminiGenerator):
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Model '{gen.model_name}' was not found on Google Gemini.",
                )
            if resp.status_code >= 400 and resp.status_code != 404:
                raise HTTPException(
                    status_code=status.HTTP_400_BAD_REQUEST,
                    detail=f"Provider '{gen.provider_name}' returned HTTP {resp.status_code}. Check your key and model.",
                )
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=status.HTTP_502_BAD_GATEWAY,
            detail=f"Could not reach {gen.provider_name} endpoint ({exc}). Verify Base URL and network access.",
        ) from exc

    return {
        "valid": True,
        "provider": gen.provider_name,
        "model": gen.model_name,
        "message": f"Verified connection to {gen.provider_name} ({gen.model_name}).",
    }


@router.post(
    "/query",
    response_model=QueryResponse,
    summary="Submit a text query",
)
async def submit_query(
    request: Request,
    body: QueryRequest,
    user_id: str = Depends(get_request_user_id),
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
        llm_override, _ = extract_byok_overrides(request)
        gen_override = (
            create_generator_from_override(settings, **llm_override)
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
    llm_override, _ = extract_byok_overrides(request)
    gen_override = (
        create_generator_from_override(settings, **llm_override)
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
            ):
                event_name = evt.get("event", "message")
                data_str = json.dumps(evt, ensure_ascii=False)
                yield f"event: {event_name}\ndata: {data_str}\n\n"
        finally:
            current_request_id.reset(token)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
            "X-Request-ID": rid,
        },
    )
