"""
Tests — Comprehensive Document Format Parsing, E2E Ingestion, Retrieval & Retry

Covers every supported format:
  .pdf, .docx (including tables), .txt (incl. UTF-8 Indic/Devanagari & cp1252),
  .md/.markdown, .html/.htm, .json (object, nested array, NDJSON-in-.json),
  .jsonl/.ndjson, .csv (comma, semicolon, quoted multiline, BOM, cp1252), .tsv,
  plus malformed/empty rejection and retry after a FAILED 0-chunk upload.
"""

from __future__ import annotations

import io
import json
import uuid
from typing import Optional, Sequence

import pytest
from docx import Document as DocxDocument
from fastapi.testclient import TestClient
import pymupdf

from app.analytics.metrics import MetricsStore
from app.api.routes_documents import (
    get_optional_authenticated_user_id,
    get_request_user_id,
    require_authenticated_user_id,
)
from app.core.config import Settings
from app.core.errors import InputValidationError
from app.db.connection import DatabaseManager
from app.ingestion.loaders import SUPPORTED_EXTENSIONS, load_document_bytes
from app.ingestion.store import DocumentStatus, DocumentStore
from app.main import create_app
from app.pipeline.interfaces import GenerationResult, ScoredChunk
from app.pipeline.runtime import SamvadRuntime, set_runtime


class _StubLLM:
    provider_name = "stub"
    model_name = "stub-llm"

    async def generate(
        self,
        query: str,
        context: Sequence[ScoredChunk],
        language: Optional[str] = None,
    ) -> GenerationResult:
        return GenerationResult(
            answer=f"Answer from evidence: {context[0].text[:80]} [1]",
            grounded=True,
            confidence_score=0.92,
            sources_used=[context[0].chunk_id],
        )


def _make_pdf_bytes(text: str) -> bytes:
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), text)
    out = doc.tobytes()
    doc.close()
    return out


def _make_docx_bytes(paragraph_text: str, table_rows: list[list[str]]) -> bytes:
    doc = DocxDocument()
    doc.add_paragraph(paragraph_text)
    if table_rows:
        table = doc.add_table(rows=len(table_rows), cols=len(table_rows[0]))
        for r_idx, row in enumerate(table_rows):
            for c_idx, val in enumerate(row):
                table.rows[r_idx].cells[c_idx].text = val
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


@pytest.fixture
def isolated_env(tmp_path):
    settings = Settings(
        _env_file=None,
        environment="development",
        database_url="",
        sqlite_db_path=str(tmp_path / "samvad_fmt.db"),
        vector_db_path=str(tmp_path / "vec_index"),
        max_document_upload_bytes=10 * 1024 * 1024,
    )
    runtime = SamvadRuntime(
        settings=settings,
        metrics_store=MetricsStore(),
        generator=_StubLLM(),
    )
    runtime.document_store = DocumentStore(
        db=DatabaseManager(sqlite_db_path=tmp_path / "samvad_fmt.db")
    )
    set_runtime(runtime)
    test_uid = f"usr_fmt_{uuid.uuid4().hex[:8]}"
    app = create_app()
    app.dependency_overrides[require_authenticated_user_id] = lambda: test_uid
    app.dependency_overrides[get_request_user_id] = lambda: test_uid
    app.dependency_overrides[get_optional_authenticated_user_id] = lambda: test_uid
    with TestClient(app) as client:
        yield client, runtime, test_uid
    set_runtime(None)


def test_supported_extensions_include_all_advertised_formats():
    expected = {
        ".txt",
        ".md",
        ".markdown",
        ".pdf",
        ".docx",
        ".html",
        ".htm",
        ".json",
        ".jsonl",
        ".ndjson",
        ".csv",
        ".tsv",
    }
    assert expected.issubset(SUPPORTED_EXTENSIONS)


def test_json_compact_formatting_and_ndjson_fallback():
    records = [
        {
            "id": "2401.00001",
            "title": "Hybrid Retrieval for Indic Research",
            "authors": ["Aarav Mehta", "Priya Nair"],
            "abstract": "We benchmark BM25 and dense vectors for Devanagari questions.",
        },
        {
            "id": "2401.00002",
            "title": "Compact JSON Chunking",
            "authors": ["Rohan Iyer"],
            "abstract": "Flattening JSON reduces token overhead significantly.",
        },
    ]
    pretty = json.dumps(records, indent=2)
    loaded_arr = load_document_bytes(filename="papers.json", raw_bytes=pretty.encode("utf-8"))
    assert loaded_arr.media_type == "application/json"
    assert loaded_arr.metadata.get("record_count") == 2
    assert "title: Hybrid Retrieval for Indic Research" in loaded_arr.content
    assert "authors: Aarav Mehta, Priya Nair" in loaded_arr.content
    assert "{" not in loaded_arr.content
    assert len(loaded_arr.content) < len(pretty)

    # NDJSON saved with a `.json` extension (like ArXiv/Kaggle exports)
    ndjson_payload = "\n".join(json.dumps(r) for r in records) + "\n"
    loaded_ndjson = load_document_bytes(
        filename="arxiv_part_1.json",
        raw_bytes=ndjson_payload.encode("utf-8"),
    )
    assert loaded_ndjson.metadata == {"format": "jsonl", "record_count": 2}
    assert "Compact JSON Chunking" in loaded_ndjson.content

    # Explicit .jsonl and .ndjson extensions
    for ext in (".jsonl", ".ndjson"):
        doc = load_document_bytes(
            filename=f"dataset{ext}",
            raw_bytes=ndjson_payload.encode("utf-8"),
        )
        assert doc.media_type == "application/x-ndjson"
        assert "Devanagari questions" in doc.content


def test_csv_and_tsv_variants_including_semicolon_bom_cp1252_and_multiline():
    csv_multiline = (
        "\ufeffname,role,notes\n"
        'Aditi Rao,Lead Scientist,"Specializes in NLP,\nmultilingual RAG & citations"\n'
        "Kabir Sen,Systems Engineer,Optimizes memory footprint\n"
    ).encode("utf-8")
    loaded_csv = load_document_bytes(filename="team.csv", raw_bytes=csv_multiline)
    assert loaded_csv.media_type == "text/csv"
    assert loaded_csv.metadata["row_count"] == 2
    assert "Columns: name, role, notes" in loaded_csv.content
    assert "role: Lead Scientist" in loaded_csv.content
    assert "multilingual RAG & citations" in loaded_csv.content

    # Semicolon-delimited CSV in cp1252 encoding
    semi_csv = "city;product;note\nPune;Sensors;Café grade — ISO 9001\n".encode("cp1252")
    loaded_semi = load_document_bytes(filename="sales_eu.csv", raw_bytes=semi_csv)
    assert loaded_semi.metadata["delimiter"] == ";"
    assert "Café grade" in loaded_semi.content

    # TSV
    tsv_bytes = "mission\tyear\tstatus\nChandrayaan-3\t2023\tSuccess\nAditya-L1\t2023\tActive\n".encode("utf-8")
    loaded_tsv = load_document_bytes(filename="missions.tsv", raw_bytes=tsv_bytes)
    assert loaded_tsv.media_type == "text/tab-separated-values"
    assert "mission: Chandrayaan-3" in loaded_tsv.content
    assert "status: Active" in loaded_tsv.content

    # Comma CSV whose quoted prose contains semicolons and pipes must still pick comma
    tricky_csv = (
        'id,title,summary\n'
        '1,"Paper; Part A | v1","Results: x = 1; y = 2 | fast; clean; accurate"\n'
        '2,"Paper; Part B | v2","Notes: a = 3; b = 4 | robust; steady; verified"\n'
    ).encode("utf-8")
    loaded_tricky = load_document_bytes(filename="tricky_prose.csv", raw_bytes=tricky_csv)
    assert loaded_tricky.metadata["delimiter"] == ",", f"Got wrong delimiter: {loaded_tricky.metadata}"
    assert "title: Paper; Part A | v1" in loaded_tricky.content


def test_docx_extracts_both_paragraphs_and_tables():
    raw = _make_docx_bytes(
        "Quarterly Mission Summary for Gaganyaan testing.",
        [
            ["Subsystem", "Owner", "Status"],
            ["Crew Escape", "VSSC", "Qualified"],
            ["Thermal Shield", "ISRO", "Verified"],
        ],
    )
    loaded = load_document_bytes(filename="mission_brief.docx", raw_bytes=raw)
    assert "Gaganyaan testing" in loaded.content
    assert "Crew Escape | VSSC | Qualified" in loaded.content
    assert "Thermal Shield | ISRO | Verified" in loaded.content


def test_html_skips_scripts_styles_and_decodes_entities():
    html = (
        "<html><head><style>body{color:red}</style>"
        "<script>const secret='IGNOREME';</script></head>"
        "<body><h1>ISRO &amp; Research</h1>"
        "<table><tr><th>Item</th><th>Value</th></tr>"
        "<tr><td>Orbit</td><td>L1 Halo</td></tr></table></body></html>"
    ).encode("utf-8")
    loaded = load_document_bytes(filename="report.htm", raw_bytes=html)
    assert loaded.media_type == "text/html"
    assert "IGNOREME" not in loaded.content
    assert "color:red" not in loaded.content
    assert "ISRO & Research" in loaded.content
    assert "L1 Halo" in loaded.content


def test_invalid_and_empty_inputs_raise_validation_error():
    cases = [
        ("broken.json", b"{not valid json"),
        ("empty_obj.json", b"{}"),
        ("empty_arr.json", b"[]"),
        ("empty.csv", b"   \n  "),
        ("corrupt.pdf", b"%PDF-1.4\nnot actually valid pdf bytes"),
        ("corrupt.docx", b"PK\x03\x04brokenzip"),
        ("bad_ext.xlsx", b"binary"),
    ]
    for fname, payload in cases:
        with pytest.raises(InputValidationError):
            load_document_bytes(filename=fname, raw_bytes=payload)


@pytest.mark.parametrize(
    "filename,mime,payload,query,expected_token",
    [
        pytest.param(
            "notes.txt",
            "text/plain",
            "भारत का अंतरिक्ष कार्यक्रम इसरो द्वारा संचालित है और चंद्रयान-3 इसका महत्वपूर्ण मिशन था।".encode("utf-8"),
            "चंद्रयान-3 इसरो",
            "चंद्रयान",
            id="txt_hindi",
        ),
        pytest.param(
            "guide.md",
            "text/markdown",
            b"# Mangalyaan\nMars Orbiter Mission entered Martian orbit in September 2014.",
            "Martian orbit September 2014",
            "Mangalyaan",
            id="md",
        ),
        pytest.param(
            "overview.html",
            "text/html",
            b"<html><script>bad()</script><body><p>Vikram lander touched down near the lunar south pole.</p></body></html>",
            "Vikram lander lunar south pole",
            "Vikram",
            id="html",
        ),
        pytest.param(
            "catalog.json",
            "application/json",
            json.dumps([{"name": "NavIC", "coverage": "Indian regional navigation satellite system"}]).encode("utf-8"),
            "NavIC regional navigation satellite",
            "NavIC",
            id="json_array",
        ),
        pytest.param(
            "arxiv_like.json",
            "application/json",
            (
                '{"id":"1","title":"Devanagari Dense Retrieval","abstract":"Character n-gram CountSketch vectors."}\n'
                '{"id":"2","title":"Citation Grounding","abstract":"Strict abstention on missing evidence."}\n'
            ).encode("utf-8"),
            "Devanagari CountSketch vectors",
            "CountSketch",
            id="json_ndjson",
        ),
        pytest.param(
            "papers.jsonl",
            "application/x-ndjson",
            '{"title":"Pragyan Rover","finding":"Confirmed sulfur near south pole"}\n'.encode("utf-8"),
            "Pragyan sulfur south pole",
            "sulfur",
            id="jsonl",
        ),
        pytest.param(
            "papers.ndjson",
            "application/x-ndjson",
            '{"title":"Aditya L1","orbit":"Sun-Earth Lagrange point L1"}\n'.encode("utf-8"),
            "Aditya Lagrange point",
            "Lagrange",
            id="ndjson",
        ),
        pytest.param(
            "metrics.csv",
            "text/csv",
            b"model,accuracy,language\nSamvadHybrid,94.2,Hindi\nBaselineBM25,81.5,English\n",
            "SamvadHybrid accuracy Hindi",
            "94.2",
            id="csv",
        ),
        pytest.param(
            "metrics.tsv",
            "text/tab-separated-values",
            b"sensor\trange_km\nLaserAltimeter\t120\nThermalProbe\t15\n",
            "LaserAltimeter range_km",
            "120",
            id="tsv",
        ),
        pytest.param(
            "brief.pdf",
            "application/pdf",
            _make_pdf_bytes("Cryogenic stage CE-20 powers the LVM3 upper stage rocket."),
            "CE-20 LVM3 cryogenic",
            "CE-20",
            id="pdf",
        ),
        pytest.param(
            "spec.docx",
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            _make_docx_bytes(
                "SAMVAD voice specification.",
                [["Component", "Value"], ["SampleRate", "16kHz"]],
            ),
            "SampleRate 16kHz",
            "16kHz",
            id="docx_with_table",
        ),
    ],
)
def test_end_to_end_upload_query_delete_for_every_format(
    isolated_env,
    filename: str,
    mime: str,
    payload: bytes,
    query: str,
    expected_token: str,
):
    client, _runtime, _uid = isolated_env

    up = client.post(
        "/api/v1/documents",
        files={"file": (filename, payload, mime)},
    )
    assert up.status_code == 200, up.text
    up_json = up.json()
    assert up_json["duplicate"] is False
    assert up_json["document"]["status"] == "indexed"
    assert up_json["document"]["chunk_count"] >= 1
    doc_id = up_json["document"]["doc_id"]

    # Chunks endpoint returns extracted text
    chks = client.get(f"/api/v1/documents/{doc_id}/chunks")
    assert chks.status_code == 200
    all_chunk_text = " ".join(c["text"] for c in chks.json()["chunks"])
    assert expected_token in all_chunk_text

    # Hybrid retrieval finds the uploaded document
    qr = client.post(
        "/api/v1/query",
        json={"query": query, "retriever_strategy": "hybrid", "top_k": 3},
    )
    assert qr.status_code == 200, qr.text
    q_json = qr.json()
    assert q_json["status"] == "completed"
    assert q_json["grounded"] is True
    assert len(q_json["sources"]) >= 1
    assert expected_token in " ".join(s["text"] for s in q_json["sources"])

    # Clean delete
    dl = client.delete(f"/api/v1/documents/{doc_id}")
    assert dl.status_code == 200
    assert dl.json()["deleted"] is True


def test_reupload_retries_previously_failed_zero_chunk_document(isolated_env):
    client, runtime, uid = isolated_env
    payload = b"id,topic,detail\n1,RetryTest,Recovered after transient indexing crash\n"
    loaded = load_document_bytes(filename="retry.csv", raw_bytes=payload)

    # Simulate a prior crashed upload left in FAILED state with 0 chunks
    rec, created = runtime.document_store.register_document(
        filename=loaded.filename,
        content_hash=loaded.content_hash,
        media_type=loaded.media_type,
        metadata=loaded.metadata,
        user_id=uid,
    )
    assert created is True
    runtime.document_store.update_status(
        rec.doc_id, DocumentStatus.FAILED, error_message="simulated OOM"
    )

    # Re-uploading identical bytes must retry indexing instead of skipping as duplicate
    up = client.post(
        "/api/v1/documents",
        files={"file": ("retry.csv", payload, "text/csv")},
    )
    assert up.status_code == 200, up.text
    body = up.json()
    assert body["duplicate"] is False
    assert body["document"]["doc_id"] == rec.doc_id
    assert body["document"]["status"] == "indexed"
    assert body["document"]["chunk_count"] >= 1
    assert body["document"]["error_message"] is None
