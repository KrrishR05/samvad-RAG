"""
Tests — Analytics MetricsStore & Endpoints
"""

import pytest
from httpx import ASGITransport, AsyncClient

from app.analytics.metrics import MetricsStore
from app.main import app
from app.schemas.analytics import LatencyRecord


def test_metrics_store_bounded_capacity():
    store = MetricsStore(max_records=3)
    for i in range(5):
        store.record(LatencyRecord(request_id=f"r-{i}", total_ms=float(i * 10)))

    assert store.total_requests == 3
    stats = store.get_latency_stats()
    assert stats.overall is not None
    assert stats.overall.min == 20.0
    assert stats.overall.max == 40.0


def test_metrics_store_empty_and_clear():
    store = MetricsStore()
    assert store.get_summary().total_requests == 0
    store.record(LatencyRecord(request_id="r-1", retrieval_ms=12.0, total_ms=25.0))
    assert store.get_summary().total_requests == 1
    store.clear()
    assert store.total_requests == 0


@pytest.mark.asyncio
async def test_analytics_endpoints_empty():
    from app.analytics.metrics import get_metrics_store

    get_metrics_store().clear()
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        summary = await client.get("/api/v1/analytics/summary")
        latency = await client.get("/api/v1/analytics/latency")

    assert summary.status_code == 200
    assert summary.json()["total_requests"] == 0
    assert latency.status_code == 200
    assert latency.json()["total_records"] == 0


@pytest.mark.asyncio
async def test_analytics_per_user_isolation():
    from app.analytics.metrics import get_metrics_store

    store = get_metrics_store()
    store.clear()
    store.record(LatencyRecord(request_id="req-a-1", user_id="usr_alice", total_ms=120.0))
    store.record(LatencyRecord(request_id="req-a-2", user_id="usr_alice", total_ms=180.0))
    store.record(LatencyRecord(request_id="req-c-1", user_id="usr_charlie", total_ms=90.0))

    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as client:
        # Brand new user Bob sees zero traces and zero summary count
        bob_records = await client.get("/api/v1/analytics/records", headers={"X-User-ID": "usr_bob"})
        bob_summary = await client.get("/api/v1/analytics/summary", headers={"X-User-ID": "usr_bob"})
        bob_latency = await client.get("/api/v1/analytics/latency", headers={"X-User-ID": "usr_bob"})
        assert bob_records.status_code == 200
        assert bob_records.json() == []
        assert bob_summary.json()["total_requests"] == 0
        assert bob_latency.json()["total_records"] == 0

        # Alice sees only her 2 traces
        alice_records = await client.get("/api/v1/analytics/records", headers={"X-User-ID": "usr_alice"})
        assert len(alice_records.json()) == 2
        assert {r["request_id"] for r in alice_records.json()} == {"req-a-1", "req-a-2"}

        # Purging Alice removes only Alice's traces; Charlie keeps hers
        store.delete_for_user("usr_alice")
        assert await_count(await client.get("/api/v1/analytics/records", headers={"X-User-ID": "usr_alice"})) == 0
        charlie_records = await client.get("/api/v1/analytics/records", headers={"X-User-ID": "usr_charlie"})
        assert [r["request_id"] for r in charlie_records.json()] == ["req-c-1"]


def await_count(resp) -> int:
    assert resp.status_code == 200
    return len(resp.json())

