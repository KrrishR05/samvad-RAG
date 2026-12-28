/**
 * Browser-local Bring-Your-Own-Key (BYOK) configuration helper.
 *
 * Keys are stored strictly in browser localStorage and attached per-request via
 * custom HTTP headers so users can run unlimited queries on their own LLM or
 * Sarvam AI accounts without saving credentials on SAMVAD servers.
 */

export type ByokProvider =
  | "default"
  | "gemini"
  | "openai"
  | "groq"
  | "openrouter"
  | "ollama"
  | "openai_compatible";

export interface ByokConfig {
  provider: ByokProvider;
  apiKey: string;
  model: string;
  baseUrl: string;
  sarvamApiKey: string;
}

export interface ByokProviderMeta {
  id: ByokProvider;
  label: string;
  badge: string;
  defaultModel: string;
  defaultBaseUrl: string;
  requiresKey: boolean;
  showBaseUrl: boolean;
  keyPlaceholder: string;
}

export const BYOK_STORAGE_KEY = "samvad_byok_config_v1";

export const DEFAULT_BYOK_CONFIG: ByokConfig = {
  provider: "default",
  apiKey: "",
  model: "",
  baseUrl: "",
  sarvamApiKey: "",
};

export const BYOK_PROVIDERS: ByokProviderMeta[] = [
  {
    id: "default",
    label: "SAMVAD Free",
    badge: "Default",
    defaultModel: "",
    defaultBaseUrl: "",
    requiresKey: false,
    showBaseUrl: false,
    keyPlaceholder: "",
  },
  {
    id: "gemini",
    label: "Google Gemini",
    badge: "Fast",
    defaultModel: "gemini-2.5-flash",
    defaultBaseUrl: "",
    requiresKey: true,
    showBaseUrl: false,
    keyPlaceholder: "AIzaSy...",
  },
  {
    id: "openai",
    label: "OpenAI",
    badge: "GPT",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "https://api.openai.com/v1",
    requiresKey: true,
    showBaseUrl: false,
    keyPlaceholder: "sk-...",
  },
  {
    id: "groq",
    label: "Groq",
    badge: "Ultra-Fast",
    defaultModel: "llama-3.3-70b-versatile",
    defaultBaseUrl: "https://api.groq.com/openai/v1",
    requiresKey: true,
    showBaseUrl: false,
    keyPlaceholder: "gsk_...",
  },
  {
    id: "openrouter",
    label: "OpenRouter",
    badge: "Multi-Model",
    defaultModel: "openai/gpt-4o-mini",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    requiresKey: true,
    showBaseUrl: false,
    keyPlaceholder: "sk-or-...",
  },
  {
    id: "ollama",
    label: "Ollama (Local)",
    badge: "Offline",
    defaultModel: "llama3.2",
    defaultBaseUrl: "http://localhost:11434/v1",
    requiresKey: false,
    showBaseUrl: true,
    keyPlaceholder: "Optional",
  },
  {
    id: "openai_compatible",
    label: "Custom API",
    badge: "OpenAI",
    defaultModel: "gpt-4o-mini",
    defaultBaseUrl: "http://127.0.0.1:8080/v1",
    requiresKey: false,
    showBaseUrl: true,
    keyPlaceholder: "Optional Bearer key",
  },
];

export function loadByokConfig(): ByokConfig {
  if (typeof window === "undefined") return { ...DEFAULT_BYOK_CONFIG };
  try {
    const raw = window.localStorage.getItem(BYOK_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_BYOK_CONFIG };
    const parsed = JSON.parse(raw) as Partial<ByokConfig>;
    const validProviders = new Set(BYOK_PROVIDERS.map((p) => p.id));
    const provider: ByokProvider =
      parsed.provider && validProviders.has(parsed.provider)
        ? parsed.provider
        : "default";
    return {
      provider,
      apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
      baseUrl: typeof parsed.baseUrl === "string" ? parsed.baseUrl : "",
      sarvamApiKey:
        typeof parsed.sarvamApiKey === "string" ? parsed.sarvamApiKey : "",
    };
  } catch {
    return { ...DEFAULT_BYOK_CONFIG };
  }
}

export function saveByokConfig(cfg: ByokConfig): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(BYOK_STORAGE_KEY, JSON.stringify(cfg));
    window.dispatchEvent(new Event("samvad-byok-updated"));
  } catch {
    // Ignore storage quota / privacy mode blocks
  }
}

export function clearByokConfig(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(BYOK_STORAGE_KEY);
    window.dispatchEvent(new Event("samvad-byok-updated"));
  } catch {
    // Ignore storage errors
  }
}

export function hasActiveByokLlm(cfg?: ByokConfig): boolean {
  const active = cfg ?? loadByokConfig();
  if (active.provider === "default") return false;
  const meta = BYOK_PROVIDERS.find((p) => p.id === active.provider);
  if (!meta) return false;
  return !meta.requiresKey || active.apiKey.trim().length > 0;
}

export interface KeyMismatchInfo {
  label: string;
  switchTo: ByokProvider | null;
  reason?: string;
}

/**
 * Detect when an API key's well-known prefix clearly belongs to a different
 * provider (or an unsupported provider / Sarvam voice key field).
 */
export function detectKeyMismatchInfo(
  selectedProvider: ByokProvider,
  apiKey: string
): KeyMismatchInfo | null {
  const k = apiKey.trim();
  if (!k || selectedProvider === "default") return null;

  if (k.startsWith("sk-ant-")) {
    return {
      label: "Anthropic",
      switchTo: null,
      reason:
        "Anthropic keys are not directly supported. Use OpenRouter or an OpenAI-compatible proxy instead.",
    };
  }
  if (k.startsWith("sk_")) {
    return {
      label: "Sarvam AI",
      switchTo: null,
      reason:
        "This looks like a Sarvam AI voice key. Paste it in the Optional Voice Key (Sarvam AI) field below instead.",
    };
  }

  let detected: ByokProvider | null = null;
  if (k.startsWith("AIza")) {
    detected = "gemini";
  } else if (k.startsWith("gsk_")) {
    detected = "groq";
  } else if (k.startsWith("sk-or-")) {
    detected = "openrouter";
  } else if (k.startsWith("sk-")) {
    detected = "openai";
  }

  if (
    detected &&
    detected !== selectedProvider &&
    selectedProvider !== "openai_compatible"
  ) {
    const meta = BYOK_PROVIDERS.find((p) => p.id === detected);
    return {
      label: meta?.label || detected,
      switchTo: detected,
    };
  }
  return null;
}

/**
 * Detect when an API key's well-known prefix clearly belongs to a different provider.
 * Returns the detected provider id if mismatched, or null if consistent/unknown.
 */
export function detectKeyProviderMismatch(
  selectedProvider: ByokProvider,
  apiKey: string
): ByokProvider | null {
  return detectKeyMismatchInfo(selectedProvider, apiKey)?.switchTo ?? null;
}

export interface ActiveLlmDisplay {
  isByok: boolean;
  configured: boolean;
  providerId: string;
  providerLabel: string;
  modelName: string;
  sidebarLabel: string;
}

export function resolveActiveLlmDisplay(
  status?: { llm_configured?: boolean; llm_provider?: string | null; llm_model?: string | null } | null,
  byok?: ByokConfig
): ActiveLlmDisplay {
  const cfg = byok ?? loadByokConfig();
  const byokActive = hasActiveByokLlm(cfg);
  const meta = BYOK_PROVIDERS.find((p) => p.id === cfg.provider);

  if (byokActive) {
    const modelName = cfg.model.trim() || meta?.defaultModel || "custom-model";
    const shortProvider = cfg.provider === "openai_compatible" ? "custom" : cfg.provider;
    return {
      isByok: true,
      configured: true,
      providerId: cfg.provider,
      providerLabel: `${meta?.label || cfg.provider} (BYOK)`,
      modelName,
      sidebarLabel: `${shortProvider}:${modelName}`,
    };
  }

  const configured = Boolean(status?.llm_configured);
  const providerId = status?.llm_provider || "";
  const modelName = status?.llm_model || (configured ? "gemini-3.5-flash-lite" : "unconfigured");
  const sidebarLabel = configured
    ? providerId === "gemini"
      ? "gemini-flash"
      : `${providerId}:${modelName}`
    : "llm:off";

  return {
    isByok: false,
    configured,
    providerId: providerId || "gemini",
    providerLabel:
      providerId === "gemini"
        ? "Google Gemini"
        : providerId || "Google Gemini",
    modelName,
    sidebarLabel,
  };
}

function normalizeModel(provider: ByokProvider, model: string): string {
  const trimmed = model.trim();
  if (provider === "gemini" && trimmed.startsWith("models/")) {
    return trimmed.slice("models/".length).trim();
  }
  return trimmed;
}

function normalizeBaseUrl(baseUrl: string): string {
  let cleaned = baseUrl.trim().replace(/\/+$/, "");
  for (const suffix of ["/chat/completions", "/models"]) {
    if (cleaned.toLowerCase().endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).replace(/\/+$/, "");
    }
  }
  return cleaned;
}

export function getByokHeaders(): Record<string, string> {
  if (typeof window === "undefined") return {};
  const cfg = loadByokConfig();
  const headers: Record<string, string> = {};

  if (hasActiveByokLlm(cfg)) {
    const meta = BYOK_PROVIDERS.find((p) => p.id === cfg.provider);
    headers["X-LLM-Provider"] = cfg.provider;
    if (cfg.apiKey.trim()) {
      headers["X-LLM-API-Key"] = cfg.apiKey.trim();
    }
    const model = normalizeModel(cfg.provider, cfg.model || meta?.defaultModel || "");
    if (model) {
      headers["X-LLM-Model"] = model;
    }
    const baseUrl = normalizeBaseUrl(cfg.baseUrl || meta?.defaultBaseUrl || "");
    if (baseUrl) {
      headers["X-LLM-Base-URL"] = baseUrl;
    }
  }

  if (cfg.sarvamApiKey.trim()) {
    headers["X-Sarvam-API-Key"] = cfg.sarvamApiKey.trim();
  }

  return headers;
}
