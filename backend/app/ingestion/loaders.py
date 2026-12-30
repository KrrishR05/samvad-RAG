"""
SAMVAD Ingestion — Document Loaders

Parses TXT, Markdown, PDF (PyMuPDF), DOCX (python-docx), HTML, JSON, JSONL/NDJSON,
CSV, and TSV into clean, RAG-ready normalized text with source provenance.
"""

from __future__ import annotations

import csv
import io
import json
import sys
from dataclasses import dataclass, field
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Optional

from app.core.errors import InputValidationError
from app.ingestion.normalizer import normalize_text, sha256_text

SUPPORTED_EXTENSIONS: frozenset[str] = frozenset(
    {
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
)

# Raise CSV field limit safely on 64-bit/32-bit platforms for large abstract/text columns.
_MAX_CSV_FIELD_SIZE = min(sys.maxsize, 10 * 1024 * 1024)
try:
    csv.field_size_limit(_MAX_CSV_FIELD_SIZE)
except OverflowError:
    csv.field_size_limit(1024 * 1024)

_HTML_BLOCK_TAGS = frozenset(
    {
        "p",
        "br",
        "div",
        "li",
        "ul",
        "ol",
        "h1",
        "h2",
        "h3",
        "h4",
        "h5",
        "h6",
        "tr",
        "td",
        "th",
        "section",
        "article",
        "header",
        "footer",
        "pre",
        "blockquote",
        "hr",
    }
)
_HTML_INLINE_CELL_TAGS = frozenset({"td", "th"})


@dataclass
class LoadedDocument:
    """Normalized document extracted from a file or byte payload."""

    filename: str
    media_type: str
    content: str
    content_hash: str
    language: Optional[str] = None
    metadata: dict[str, Any] = field(default_factory=dict)


class _TextHTMLParser(HTMLParser):
    """Minimal stdlib HTML-to-text extractor ignoring script/style tags."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip_depth = 0
        self._parts: list[str] = []

    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:
        t = tag.lower()
        if t in {"script", "style", "noscript", "svg"}:
            self._skip_depth += 1
        elif self._skip_depth == 0:
            if t in _HTML_INLINE_CELL_TAGS:
                self._parts.append(" | ")
            elif t in _HTML_BLOCK_TAGS:
                self._parts.append("\n")

    def handle_endtag(self, tag: str) -> None:
        t = tag.lower()
        if t in {"script", "style", "noscript", "svg"} and self._skip_depth > 0:
            self._skip_depth -= 1
        elif self._skip_depth == 0 and t in _HTML_BLOCK_TAGS and t not in _HTML_INLINE_CELL_TAGS:
            self._parts.append("\n")

    def handle_data(self, data: str) -> None:
        if self._skip_depth == 0:
            self._parts.append(data)

    def get_text(self) -> str:
        return "".join(self._parts)


def _decode_text_bytes(raw: bytes) -> str:
    for encoding in ("utf-8-sig", "utf-8", "utf-16", "cp1252"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1", errors="replace")


def _extract_pdf_bytes(raw: bytes, safe_name: str) -> tuple[str, dict[str, Any]]:
    import pymupdf  # type: ignore[import-untyped]

    pages_text: list[str] = []
    try:
        with pymupdf.open(stream=raw, filetype="pdf") as doc:
            if getattr(doc, "needs_pass", False):
                raise InputValidationError(
                    f"PDF '{safe_name}' is password-protected and cannot be parsed."
                )
            page_count = len(doc)
            for page in doc:
                txt = page.get_text("text")
                if txt and txt.strip():
                    pages_text.append(txt)
    except InputValidationError:
        raise
    except Exception as exc:
        raise InputValidationError(
            f"Failed to parse PDF '{safe_name}': {exc}"
        ) from exc
    return "\n\n".join(pages_text), {"page_count": page_count}


def _extract_docx_bytes(raw: bytes, safe_name: str) -> str:
    from docx import Document  # type: ignore[import-untyped]

    try:
        document = Document(io.BytesIO(raw))
        blocks: list[str] = []
        for p in document.paragraphs:
            if p.text and p.text.strip():
                blocks.append(p.text.strip())
        # Include tables (resumes, specs, pricing, invoices, reports)
        for table in document.tables:
            for row in table.rows:
                cells = [c.text.strip().replace("\n", " ") for c in row.cells]
                # Deduplicate adjacent merged-cell duplicates
                deduped: list[str] = []
                for cell in cells:
                    if cell and (not deduped or deduped[-1] != cell):
                        deduped.append(cell)
                if deduped:
                    blocks.append(" | ".join(deduped))
    except Exception as exc:
        raise InputValidationError(
            f"Failed to parse DOCX '{safe_name}': {exc}"
        ) from exc
    return "\n\n".join(blocks)


def _extract_html_bytes(raw: bytes) -> str:
    parser = _TextHTMLParser()
    parser.feed(_decode_text_bytes(raw))
    parser.close()
    return parser.get_text()


def _format_json_scalar(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value).strip()


def _format_json_value(value: Any, *, prefix: str = "", depth: int = 0) -> list[str]:
    """
    Flatten arbitrary JSON into compact, searchable `key: value` lines instead of
    indented brace/quote syntax noise — cuts chunk bloat ~40-60% and improves RAG quality.
    """
    if value is None:
        return []
    if isinstance(value, (str, int, float, bool)):
        scalar = _format_json_scalar(value)
        if not scalar:
            return []
        return [f"{prefix}: {scalar}" if prefix else scalar]

    lines: list[str] = []
    if isinstance(value, dict):
        for k, v in value.items():
            key_str = str(k).strip()
            if not key_str or v is None or v == "" or v == [] or v == {}:
                continue
            label = f"{prefix}.{key_str}" if prefix else key_str
            if isinstance(v, (str, int, float, bool)):
                scalar = _format_json_scalar(v)
                if scalar:
                    lines.append(f"{label}: {scalar}")
            elif isinstance(v, list) and all(
                isinstance(x, (str, int, float, bool)) or x is None for x in v
            ):
                joined = ", ".join(_format_json_scalar(x) for x in v if x is not None and str(x).strip())
                if joined:
                    lines.append(f"{label}: {joined}")
            else:
                if depth >= 6:
                    lines.append(f"{label}: {json.dumps(v, ensure_ascii=False)}")
                else:
                    lines.extend(_format_json_value(v, prefix=label, depth=depth + 1))
        return lines

    if isinstance(value, list):
        if all(isinstance(x, (str, int, float, bool)) or x is None for x in value):
            joined = ", ".join(
                _format_json_scalar(x) for x in value if x is not None and str(x).strip()
            )
            if joined:
                return [f"{prefix}: {joined}" if prefix else joined]
            return []

        for idx, item in enumerate(value, start=1):
            item_lines = _format_json_value(item, prefix="", depth=depth + 1)
            if not item_lines:
                continue
            header = f"{prefix} [{idx}]" if prefix else f"Record {idx}"
            if len(item_lines) == 1 and ":" not in item_lines[0][:24]:
                lines.append(f"{header}: {item_lines[0]}")
            else:
                lines.append(f"{header}:\n" + "\n".join(item_lines))
        return lines

    return [f"{prefix}: {value}" if prefix else str(value)]


def _parse_json_or_ndjson(text: str, safe_name: str) -> tuple[Any, dict[str, Any]]:
    """Parse standard JSON, or fall back seamlessly to JSON Lines / NDJSON."""
    stripped = text.strip()
    if not stripped:
        raise InputValidationError(f"JSON file '{safe_name}' is empty.")

    try:
        parsed = json.loads(stripped)
        meta: dict[str, Any] = {"format": "json"}
        if isinstance(parsed, list):
            meta["record_count"] = len(parsed)
        return parsed, meta
    except json.JSONDecodeError as std_err:
        # Try JSON Lines / NDJSON (very common for ArXiv, Kaggle, HuggingFace datasets)
        records: list[Any] = []
        valid_lines = 0
        for line_no, raw_line in enumerate(stripped.splitlines(), start=1):
            line = raw_line.strip().rstrip(",")
            if not line or line in {"[", "]"}:
                continue
            try:
                records.append(json.loads(line))
                valid_lines += 1
            except json.JSONDecodeError:
                if valid_lines == 0:
                    raise InputValidationError(
                        f"Invalid JSON in '{safe_name}' (line {std_err.lineno}, column {std_err.colno}): {std_err.msg}"
                    ) from std_err
                raise InputValidationError(
                    f"Invalid JSON/JSONL in '{safe_name}' at line {line_no}."
                ) from std_err
        if not records:
            raise InputValidationError(
                f"Invalid JSON in '{safe_name}': {std_err.msg}"
            ) from std_err
        return records, {"format": "jsonl", "record_count": len(records)}


def _extract_json_bytes(raw: bytes, safe_name: str) -> tuple[str, dict[str, Any]]:
    text = _decode_text_bytes(raw)
    parsed, meta = _parse_json_or_ndjson(text, safe_name)
    if isinstance(parsed, str):
        return parsed, meta
    if isinstance(parsed, list):
        blocks: list[str] = []
        for idx, item in enumerate(parsed, start=1):
            item_lines = _format_json_value(item)
            if not item_lines:
                continue
            if isinstance(item, dict):
                blocks.append(f"Record {idx}\n" + "\n".join(item_lines))
            else:
                blocks.append(f"Record {idx}: " + " | ".join(item_lines))
        return "\n\n".join(blocks), meta
    return "\n".join(_format_json_value(parsed)), meta


def _extract_csv_bytes(raw: bytes, safe_name: str, *, is_tsv: bool = False) -> tuple[str, dict[str, Any]]:
    text = _decode_text_bytes(raw)
    if not text.strip():
        raise InputValidationError(f"CSV file '{safe_name}' is empty.")

    delimiter = "\t" if is_tsv else ","
    if not is_tsv:
        sample = text[:8192]
        try:
            dialect = csv.Sniffer().sniff(sample, delimiters=",;\t|")
            delimiter = dialect.delimiter
        except csv.Error:
            delimiter = ","

    try:
        reader = csv.reader(io.StringIO(text), delimiter=delimiter)
        rows = [row for row in reader if any(cell.strip() for cell in row)]
    except csv.Error as exc:
        raise InputValidationError(
            f"Failed to parse CSV '{safe_name}': {exc}"
        ) from exc

    if not rows:
        raise InputValidationError(f"No readable rows found in '{safe_name}'.")

    headers = [h.strip() for h in rows[0]]
    has_header = any(headers) and len(rows) > 1
    data_rows = rows[1:] if has_header else rows

    lines: list[str] = []
    if has_header:
        lines.append("Columns: " + ", ".join(h for h in headers if h))

    for row_idx, row in enumerate(data_rows, start=1):
        pairs: list[str] = []
        for col_idx, val in enumerate(row):
            clean_val = val.replace("\r\n", " ").replace("\n", " ").strip()
            if not clean_val:
                continue
            if has_header and col_idx < len(headers) and headers[col_idx]:
                pairs.append(f"{headers[col_idx]}: {clean_val}")
            else:
                pairs.append(f"col_{col_idx + 1}: {clean_val}" if has_header else clean_val)
        if pairs:
            lines.append(f"Row {row_idx}: " + " | ".join(pairs))

    if not lines:
        raise InputValidationError(f"No extractable data found in '{safe_name}'.")

    meta = {
        "format": "tsv" if is_tsv else "csv",
        "delimiter": delimiter,
        "row_count": len(data_rows),
        "column_count": len(headers),
    }
    return "\n\n".join(lines), meta


def load_document_bytes(
    *,
    filename: str,
    raw_bytes: bytes,
    language: Optional[str] = None,
    max_bytes: int = 25 * 1024 * 1024,
) -> LoadedDocument:
    """
    Validate and parse raw uploaded bytes into a normalized LoadedDocument.

    Raises:
        InputValidationError: On empty payload, oversized file, invalid syntax, or unsupported format.
    """
    safe_name = Path(filename).name
    if not safe_name:
        raise InputValidationError("Filename must not be empty.")
    if not raw_bytes:
        raise InputValidationError(f"Uploaded file '{safe_name}' is empty.")
    if len(raw_bytes) > max_bytes:
        raise InputValidationError(
            f"Uploaded file '{safe_name}' exceeds {max_bytes} bytes limit."
        )

    ext = Path(safe_name).suffix.lower()
    if ext not in SUPPORTED_EXTENSIONS:
        raise InputValidationError(
            f"Unsupported document extension '{ext}'. "
            f"Supported: {', '.join(sorted(SUPPORTED_EXTENSIONS))}"
        )

    extra_meta: dict[str, Any] = {}
    if ext in {".txt", ".md", ".markdown"}:
        raw_text = _decode_text_bytes(raw_bytes)
        media_type = "text/markdown" if ext in {".md", ".markdown"} else "text/plain"
    elif ext == ".pdf":
        raw_text, extra_meta = _extract_pdf_bytes(raw_bytes, safe_name)
        media_type = "application/pdf"
    elif ext == ".docx":
        raw_text = _extract_docx_bytes(raw_bytes, safe_name)
        media_type = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    elif ext in {".html", ".htm"}:
        raw_text = _extract_html_bytes(raw_bytes)
        media_type = "text/html"
    elif ext in {".json", ".jsonl", ".ndjson"}:
        raw_text, extra_meta = _extract_json_bytes(raw_bytes, safe_name)
        media_type = "application/json" if ext == ".json" else "application/x-ndjson"
    elif ext in {".csv", ".tsv"}:
        raw_text, extra_meta = _extract_csv_bytes(raw_bytes, safe_name, is_tsv=(ext == ".tsv"))
        media_type = "text/tab-separated-values" if ext == ".tsv" else "text/csv"
    else:  # pragma: no cover
        raise InputValidationError(f"Unsupported extension '{ext}'.")

    normalized = normalize_text(raw_text)
    if not normalized:
        raise InputValidationError(
            f"No extractable text content found in '{safe_name}'."
        )

    return LoadedDocument(
        filename=safe_name,
        media_type=media_type,
        content=normalized,
        content_hash=sha256_text(normalized),
        language=language,
        metadata=extra_meta,
    )


def load_document_file(
    path: Path,
    *,
    language: Optional[str] = None,
    max_bytes: int = 25 * 1024 * 1024,
) -> LoadedDocument:
    """Load and parse a document from a filesystem path."""
    if not path.is_file():
        raise FileNotFoundError(f"Document file not found: {path}")
    return load_document_bytes(
        filename=path.name,
        raw_bytes=path.read_bytes(),
        language=language,
        max_bytes=max_bytes,
    )
