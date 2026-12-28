/**
 * SAMVAD API Client
 *
 * Typed API functions for communicating with the FastAPI backend.
 * All fetch calls are centralised here.
 */

import type {
  AnalyticsSummaryResponse,
  ChunkStrategy,
  DocumentChunksResponse,
  DocumentDeleteResponse,
  DocumentListResponse,
  DocumentUploadResponse,
  HealthResponse,
  LatencyRecordItem,
  LatencyStatsResponse,
  PipelineStatusResponse,
  QueryRequest,
  QueryResponse,
  RetrieverStrategy,
} from "@/types/api";
import { getByokHeaders } from "@/lib/byok";
import { isExplicitlyLoggedOut, syncGuestRemainingFromHeader } from "@/lib/guest";

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";

function hasAuthToken(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(localStorage.getItem("samvad_auth_token"));
  } catch {
    return false;
  }
}

export function getAuthHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const headers: Record<string, string> = {};
  try {
    const token = localStorage.getItem("samvad_auth_token");
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    } else if (isExplicitlyLoggedOut()) {
      headers["X-Explicit-Logout"] = "true";
    }
    const storedUser = localStorage.getItem("samvad_auth_user");
    if (storedUser) {
      const parsed = JSON.parse(storedUser);
      if (parsed?.id) {
        headers["X-User-ID"] = parsed.id;
      }
    }
    if (!headers["X-User-ID"]) {
      let guestId = localStorage.getItem("samvad_guest_id");
      if (!guestId) {
        guestId = "guest_" + Math.random().toString(36).substring(2, 10);
        localStorage.setItem("samvad_guest_id", guestId);
      }
      headers["X-User-ID"] = guestId;
    }
  } catch {
    // ignore storage restrictions
  }
  return headers;
}

export class ApiClientError extends Error {
  constructor(
    message: string,
    public statusCode: number,
    public code?: string
  ) {
    super(message);
    this.name = "ApiClientError";
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const url = `${API_BASE}${path}`;
  const authHeaders = getAuthHeaders();
  const byokHeaders = hasAuthToken() ? getByokHeaders() : {};
  let res: Response;
  try {
    res = await fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        ...authHeaders,
        ...byokHeaders,
        ...options?.headers,
      },
    });
  } catch {
    throw new ApiClientError(
      "Network connection lost or SAMVAD server is temporarily unreachable. Please check your connection and retry.",
      0,
      "NETWORK_ERROR"
    );
  }

  syncGuestRemainingFromHeader(res.headers.get("X-Guest-Queries-Remaining"));

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detailMessage =
      body?.error?.message ||
      (typeof body?.detail === "string" ? body.detail : null) ||
      `Request failed: ${res.status}`;
    throw new ApiClientError(detailMessage, res.status, body?.error?.code);
  }

  return res.json() as Promise<T>;
}

export interface SharedSessionResponse {
  share_id: string;
  title: string;
  created_at: string;
}

export interface SharedSessionDetail {
  share_id: string;
  title: string;
  turns: Array<{
    id?: string;
    query: string;
    kind?: string;
    createdAt?: string;
    response?: QueryResponse;
  }>;
  created_at: string;
}

export async function createShareLink(
  title: string,
  turns: unknown[]
): Promise<SharedSessionResponse> {
  return request<SharedSessionResponse>("/api/v1/share", {
    method: "POST",
    body: JSON.stringify({ title, turns }),
  });
}

export async function getSharedSession(
  shareId: string
): Promise<SharedSessionDetail> {
  return request<SharedSessionDetail>(`/api/v1/share/${encodeURIComponent(shareId)}`);
}

export async function healthCheck(): Promise<HealthResponse> {
  return request<HealthResponse>("/health");
}

export async function getPipelineStatus(): Promise<PipelineStatusResponse> {
  return request<PipelineStatusResponse>("/api/v1/pipeline/status");
}

export interface ByokVerifyResponse {
  valid: boolean;
  provider: string;
  model: string;
  sarvam_valid?: boolean | null;
  message: string;
}

export async function verifyByokCredentials(payload: {
  provider: string;
  api_key: string;
  model: string;
  base_url: string;
  sarvam_api_key?: string;
}): Promise<ByokVerifyResponse> {
  return request<ByokVerifyResponse>("/api/v1/byok/verify", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

// ─── Query Endpoints ───

export async function submitTextQuery(body: QueryRequest): Promise<QueryResponse> {
  return request<QueryResponse>("/api/v1/query", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

function audioExtFromMime(mime?: string): string {
  const base = (mime || "").split(";")[0].trim().toLowerCase();
  if (base === "audio/mp4" || base === "video/mp4") return "mp4";
  if (base === "audio/x-m4a" || base === "audio/m4a") return "m4a";
  if (base === "audio/aac") return "aac";
  if (base === "audio/ogg" || base === "application/ogg") return "ogg";
  if (base === "audio/wav" || base === "audio/x-wav") return "wav";
  if (base === "audio/mpeg" || base === "audio/mp3") return "mp3";
  if (base === "audio/flac") return "flac";
  return "webm";
}

export async function submitVoiceQuery(
  audio: Blob,
  requestId?: string,
  language?: string,
  retrieverStrategy?: RetrieverStrategy,
  topK?: number
): Promise<QueryResponse> {
  const formData = new FormData();
  const ext = audioExtFromMime(audio.type);
  formData.append("audio", audio, `recording.${ext}`);
  if (requestId) formData.append("request_id", requestId);
  if (language) formData.append("language", language);
  if (retrieverStrategy) formData.append("retriever_strategy", retrieverStrategy);
  if (topK !== undefined) formData.append("top_k", String(topK));

  const authHeaders = getAuthHeaders();
  const byokHeaders = hasAuthToken() ? getByokHeaders() : {};
  const res = await fetch(`${API_BASE}/api/v1/voice/query`, {
    method: "POST",
    headers: {
      ...authHeaders,
      ...byokHeaders,
    },
    body: formData,
  });

  syncGuestRemainingFromHeader(res.headers.get("X-Guest-Queries-Remaining"));

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detailMessage =
      body?.error?.message ||
      (typeof body?.detail === "string" ? body.detail : null) ||
      `Voice request failed: ${res.status}`;
    throw new ApiClientError(detailMessage, res.status, body?.error?.code);
  }

  return res.json() as Promise<QueryResponse>;
}

export async function synthesizeSpeech(
  text: string,
  language?: string
): Promise<Blob> {
  const authHeaders = getAuthHeaders();
  const byokHeaders = hasAuthToken() ? getByokHeaders() : {};
  const res = await fetch(`${API_BASE}/api/v1/voice/speak`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...authHeaders,
      ...byokHeaders,
    },
    body: JSON.stringify({ text, language }),
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    const detailMessage =
      body?.error?.message ||
      (typeof body?.detail === "string" ? body.detail : null) ||
      `TTS failed: ${res.status}`;
    throw new ApiClientError(detailMessage, res.status, body?.error?.code);
  }

  return res.blob();
}

// ─── Document Management Endpoints ───

export async function listDocuments(): Promise<DocumentListResponse> {
  return request<DocumentListResponse>("/api/v1/documents");
}

export async function uploadDocument(
  file: File,
  options?: {
    language?: string;
    chunkStrategy?: ChunkStrategy;
    chunkSize?: number;
    chunkOverlap?: number;
  }
): Promise<DocumentUploadResponse> {
  const formData = new FormData();
  formData.append("file", file, file.name);
  if (options?.language) formData.append("language", options.language);
  if (options?.chunkStrategy) formData.append("chunk_strategy", options.chunkStrategy);
  if (options?.chunkSize) formData.append("chunk_size", String(options.chunkSize));
  if (options?.chunkOverlap !== undefined) {
    formData.append("chunk_overlap", String(options.chunkOverlap));
  }

  const authHeaders = getAuthHeaders();
  const res = await fetch(`${API_BASE}/api/v1/documents`, {
    method: "POST",
    headers: {
      ...authHeaders,
    },
    body: formData,
  });

  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new ApiClientError(
      body?.error?.message || `Upload failed: ${res.status}`,
      res.status,
      body?.error?.code
    );
  }

  return res.json() as Promise<DocumentUploadResponse>;
}

export async function deleteDocument(docId: string): Promise<DocumentDeleteResponse> {
  return request<DocumentDeleteResponse>(
    `/api/v1/documents/${encodeURIComponent(docId)}`,
    { method: "DELETE" }
  );
}

export async function getDocumentChunks(
  docId: string
): Promise<DocumentChunksResponse> {
  return request<DocumentChunksResponse>(
    `/api/v1/documents/${encodeURIComponent(docId)}/chunks`
  );
}

// ─── Analytics Endpoints ───

export async function getAnalyticsSummary(): Promise<AnalyticsSummaryResponse> {
  return request<AnalyticsSummaryResponse>("/api/v1/analytics/summary");
}

export async function getLatencyStats(): Promise<LatencyStatsResponse> {
  return request<LatencyStatsResponse>("/api/v1/analytics/latency");
}

export async function getRecentAnalyticsRecords(
  limit: number = 50
): Promise<LatencyRecordItem[]> {
  return request<LatencyRecordItem[]>(`/api/v1/analytics/records?limit=${limit}`);
}
