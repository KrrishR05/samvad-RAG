"""
SAMVAD API — Analytics Routes
"""

from __future__ import annotations

from fastapi import APIRouter, Depends

from app.analytics.metrics import get_metrics_store
from app.api.routes_documents import get_request_user_id
from app.schemas.analytics import (
    AnalyticsSummaryResponse,
    LatencyRecord,
    LatencyStatsResponse,
)

router = APIRouter(prefix="/api/v1", tags=["analytics"])


@router.get(
    "/analytics/summary",
    response_model=AnalyticsSummaryResponse,
    summary="Get analytics summary for the active user",
)
async def get_analytics_summary(
    user_id: str = Depends(get_request_user_id),
) -> AnalyticsSummaryResponse:
    """Return an aggregated analytics summary scoped to the active user."""
    store = get_metrics_store()
    return store.get_summary(user_id=user_id)


@router.get(
    "/analytics/latency",
    response_model=LatencyStatsResponse,
    summary="Get detailed latency statistics for the active user",
)
async def get_latency_stats(
    user_id: str = Depends(get_request_user_id),
) -> LatencyStatsResponse:
    """Return detailed per-stage latency statistics scoped to the active user."""
    store = get_metrics_store()
    return store.get_latency_stats(user_id=user_id)


@router.get(
    "/analytics/records",
    response_model=list[LatencyRecord],
    summary="Get recent pipeline query execution latency records for the active user",
)
async def get_recent_records(
    limit: int = 50,
    user_id: str = Depends(get_request_user_id),
) -> list[LatencyRecord]:
    """Return recent latency records scoped to the active user."""
    store = get_metrics_store()
    return store.get_recent_records(limit=limit, user_id=user_id)
