"use client";

import React, { useEffect, useRef, useState } from "react";
import Link from "next/link";
import type { QueryResponse, RetrieverStrategy } from "@/types/api";
import { AlertIcon, CheckIcon, CopyIcon, SamvadLogo, SpeakerIcon } from "@/components/ui/Icons";
import { ApiClientError, synthesizeSpeech } from "@/lib/api/client";
import { useAuth } from "@/context/AuthContext";
import { GUEST_MESSAGES, isExplicitlyLoggedOut } from "@/lib/guest";
import { MarkdownAnswer } from "@/components/workspace/MarkdownAnswer";

export interface ResearchTurn {
  id: string;
  query: string;
  kind: "text" | "voice";
  language?: string;
  strategy: RetrieverStrategy;
  topK?: number;
  createdAt: string;
  response?: QueryResponse | null;
  error?: string | null;
  errorStatusCode?: number;
  isLoading?: boolean;
}

interface ResearchMessageProps {
  turn: ResearchTurn;
  isInspected: boolean;
  onInspectTurn: (turnId: string, tab?: "evidence" | "pipeline", sourceIdx?: number) => void;
  onRetryTurn?: (turnId: string) => void;
  onRecordAgain?: (turnId: string) => void;
  canRetry?: boolean;
}


function formatAnswerForClipboard(markdown: string): string {
  return markdown
    // Remove fenced code block delimiters while keeping code content
    .replace(/```[a-zA-Z0-9_-]*\n?/g, "")
    // Strip markdown heading prefixes (### Title -> Title)
    .replace(/^\s{0,3}#{1,6}\s+/gm, "")
    // Convert markdown bullet markers (- item / * item) to clean bullets
    .replace(/^\s*[-*+]\s+/gm, "• ")
    // Convert markdown links [label](url) -> label
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, "$1")
    // Strip bold/italic emphasis markers (**text**, __text__, *text*, _text_)
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/_([^_\n]+)_/g, "$1")
    // Strip inline code backticks and strikethrough
    .replace(/`([^`]+)`/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    // Strip blockquote prefixes
    .replace(/^\s*>\s?/gm, "")
    // Collapse excess blank lines
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const LOADING_PHASES = [
  "Analyzing script & query intent",
  "Searching BM25 + 128d semantic vectors",
  "Synthesizing grounded answer with citations",
  "Verifying evidence & guardrails",
];

function SamvadPipelineLoader() {
  const [elapsedMs, setElapsedMs] = useState(0);

  useEffect(() => {
    const start = performance.now();
    const id = window.setInterval(() => {
      setElapsedMs(performance.now() - start);
    }, 150);
    return () => window.clearInterval(id);
  }, []);

  const phaseIdx =
    elapsedMs < 650 ? 0 : elapsedMs < 1400 ? 1 : elapsedMs < 3200 ? 2 : 3;

  return (
    <div className="py-1.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          {/* 3-dot bouncing purple wave */}
          <div className="flex items-center gap-1 pt-0.5" aria-hidden="true">
            <span className="w-2 h-2 rounded-full bg-[var(--accent)] samvad-dot-1" />
            <span className="w-2 h-2 rounded-full bg-[var(--accent)] samvad-dot-2" />
            <span className="w-2 h-2 rounded-full bg-[var(--accent)] samvad-dot-3" />
          </div>

          <span className="text-xs font-medium text-[var(--text-primary)]">
            {LOADING_PHASES[phaseIdx]}...
          </span>
        </div>

        <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]">
          LIVE · {(elapsedMs / 1000).toFixed(1)}s
        </span>
      </div>

      {/* Subtle SAMVAD shimmer lines */}
      <div className="space-y-2 pt-0.5">
        <div className="h-2.5 w-11/12 rounded-full samvad-skeleton-bar border border-[var(--border-subtle)]/50" />
        <div className="h-2.5 w-3/4 rounded-full samvad-skeleton-bar border border-[var(--border-subtle)]/50" />
      </div>
    </div>
  );
}

export function ResearchMessage({
  turn,
  isInspected,
  onInspectTurn,
  onRetryTurn,
  onRecordAgain,
  canRetry = true,
}: ResearchMessageProps) {
  const [copied, setCopied] = useState(false);
  const { isAuthenticated, openAuthModal } = useAuth();
  const [isPlayingAudio, setIsPlayingAudio] = useState(false);
  const [isAudioLoading, setIsAudioLoading] = useState(false);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioUrlRef = useRef<string | null>(null);
  const cachedAnswerKeyRef = useRef<string | null>(null);
  const resp = turn.response;

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      if (audioUrlRef.current) {
        URL.revokeObjectURL(audioUrlRef.current);
        audioUrlRef.current = null;
      }
    };
  }, []);

  const handleSpeak = async () => {
    if (isPlayingAudio && audioRef.current) {
      audioRef.current.pause();
      setIsPlayingAudio(false);
      return;
    }
    if (!resp?.answer) return;
    if (!isAuthenticated && isExplicitlyLoggedOut()) {
      openAuthModal("login", GUEST_MESSAGES.voiceRequired);
      return;
    }
    try {
      const answerKey = `${turn.language ?? "auto"}:${resp.answer}`;
      let url =
        cachedAnswerKeyRef.current === answerKey ? audioUrlRef.current : null;

      if (!url) {
        setIsAudioLoading(true);
        const blob = await synthesizeSpeech(resp.answer, turn.language);
        if (audioUrlRef.current) {
          URL.revokeObjectURL(audioUrlRef.current);
        }
        url = URL.createObjectURL(blob);
        audioUrlRef.current = url;
        cachedAnswerKeyRef.current = answerKey;
      }

      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => setIsPlayingAudio(false);
      audio.onerror = () => {
        setIsPlayingAudio(false);
        setIsAudioLoading(false);
      };
      setIsAudioLoading(false);
      setIsPlayingAudio(true);
      await audio.play();
    } catch (err) {
      if (err instanceof ApiClientError && (err.statusCode === 401 || err.code === "AUTH_REQUIRED")) {
        openAuthModal("login", err.message || GUEST_MESSAGES.voiceRequired);
      } else {
        console.error("TTS playback failed:", err);
      }
      setIsAudioLoading(false);
      setIsPlayingAudio(false);
    }
  };

  const handleCopy = async () => {
    if (!resp?.answer) return;
    if (!isAuthenticated && isExplicitlyLoggedOut()) {
      openAuthModal("login", GUEST_MESSAGES.voiceRequired);
      return;
    }
    try {
      const cleanText = formatAnswerForClipboard(resp.answer);
      await navigator.clipboard.writeText(cleanText);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // Ignore clipboard denials
    }
  };

  return (
    <div className="relative flex items-start gap-2.5 md:block">
      {/* SAMVAD Response Brand Emblem (floats in left gutter so card aligns pixel-perfectly with composer) */}
      <div
        className="shrink-0 mt-1.5 flex items-center justify-center md:absolute md:-left-10 md:top-1.5 md:mt-0"
        title="SAMVAD | संवाद"
      >
        <SamvadLogo
          className={`w-6 h-6 md:w-7 md:h-7 transition-transform ${
            turn.isLoading ? "animate-pulse" : ""
          }`}
        />
      </div>

      <article
        className={`min-w-0 flex-1 md:w-full rounded-xl border transition-colors shadow-sm ${
          isInspected
            ? "border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-md"
            : "border-[var(--border-subtle)] bg-[var(--bg-panel)]"
        }`}
      >
      {/* Query Strip */}
      <div className="px-5 py-3.5 border-b border-[var(--border-subtle)] flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 mb-1">
            <span className="text-[10px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
              {turn.kind === "voice" ? "Voice Query" : "Query"}
            </span>
            <span className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
              {turn.strategy}
            </span>
            {turn.language && (
              <span className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-surface)] text-[var(--text-muted)] border border-[var(--border-subtle)]">
                lang:{turn.language}
              </span>
            )}
          </div>
          <p className="font-display font-medium text-[15px] text-[var(--text-primary)] leading-snug">
            {turn.query}
          </p>
        </div>

        <span className="text-[11px] font-mono-tech text-[var(--text-muted)] shrink-0 mt-0.5">
          {new Date(turn.createdAt).toLocaleTimeString([], {
            hour: "2-digit",
            minute: "2-digit",
          })}
        </span>
      </div>

      {/* Answer / Loading / Error Body */}
      <div className="px-5 py-4 space-y-4">
        {turn.isLoading && <SamvadPipelineLoader />}

        {turn.error && !turn.isLoading && (
          turn.errorStatusCode === 429 ||
          turn.error.toLowerCase().includes("high traffic") ||
          turn.error.toLowerCase().includes("limit") ? (
            <div className="rounded-xl border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-4 py-3.5 space-y-3 text-sm text-[var(--text-primary)]">
              <div className="flex items-start gap-2.5">
                <AlertIcon className="w-4 h-4 text-[var(--status-warning)] shrink-0 mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-xs uppercase tracking-wider font-mono-tech text-[var(--status-warning)]">
                    Free-Tier Capacity Notice
                  </p>
                  <p className="mt-1 text-[13px] text-[var(--text-secondary)] leading-relaxed">
                    {turn.error}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pl-6">
                {onRetryTurn && canRetry ? (
                  <button
                    type="button"
                    onClick={() => onRetryTurn(turn.id)}
                    className="relative z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                      <polyline points="21 3 21 9 15 9" />
                    </svg>
                    <span>Retry</span>
                  </button>
                ) : (
                  turn.kind === "voice" && onRecordAgain && (
                    <button
                      type="button"
                      onClick={() => onRecordAgain(turn.id)}
                      className="relative z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer"
                    >
                      <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                        <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                        <line x1="12" y1="19" x2="12" y2="22" />
                      </svg>
                      <span>Record Again</span>
                    </button>
                  )
                )}
                <Link
                  href="/settings?tab=diagnostics"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--accent)] text-white hover:opacity-95 transition-opacity shadow-xs"
                >
                  <span>Connect Your Own API Key (Unlimited)</span>
                </Link>
                <Link
                  href="/settings?tab=plan"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] transition-colors"
                >
                  <span>Join Pro Waitlist</span>
                </Link>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-[var(--status-error)]/30 bg-[var(--status-error-soft)] px-4 py-3 flex flex-wrap items-start justify-between gap-3 text-sm text-[var(--text-primary)]">
              <div className="flex items-start gap-2.5 min-w-0 flex-1">
                <AlertIcon className="w-4 h-4 text-[var(--status-error)] shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-medium text-xs uppercase tracking-wider font-mono-tech text-[var(--status-error)]">
                    Request Failed
                  </p>
                  <p className="mt-1 text-[13px] text-[var(--text-secondary)] break-words">
                    {turn.error}
                  </p>
                  {turn.kind === "voice" && !canRetry && (
                    <p className="mt-1.5 text-[11px] font-mono-tech text-[var(--text-muted)]">
                      This older voice recording wasn&apos;t saved before retry support was added — click Record Again to re-submit.
                    </p>
                  )}
                </div>
              </div>

              {onRetryTurn && canRetry ? (
                <button
                  type="button"
                  onClick={() => onRetryTurn(turn.id)}
                  className="relative z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer shrink-0 shadow-xs active:scale-95"
                  title="Retry this query"
                >
                  <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 12a9 9 0 1 1-2.64-6.36" />
                    <polyline points="21 3 21 9 15 9" />
                  </svg>
                  <span>Retry</span>
                </button>
              ) : (
                turn.kind === "voice" && onRecordAgain && (
                  <button
                    type="button"
                    onClick={() => onRecordAgain(turn.id)}
                    className="relative z-10 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] hover:text-[var(--accent)] transition-colors cursor-pointer shrink-0 shadow-xs active:scale-95"
                    title="Re-record and retry this voice query"
                  >
                    <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
                      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
                      <line x1="12" y1="19" x2="12" y2="22" />
                    </svg>
                    <span>Record Again</span>
                  </button>
                )
              )}
            </div>
          )
        )}

        {resp && !turn.isLoading && (
          <>
            {/* Metadata & Status Header */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {resp.status === "completed" && (
                  <span
                    className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-mono-tech border ${
                      resp.grounded
                        ? "bg-[var(--status-success-soft)] text-[var(--status-success)] border-[var(--status-success)]/30"
                        : "bg-[var(--status-warning-soft)] text-[var(--status-warning)] border-[var(--status-warning)]/30"
                    }`}
                  >
                    <span className="w-1.5 h-1.5 rounded-full bg-current" />
                    {resp.grounded ? "Citation-Linked" : "Uncited Output"}
                  </span>
                )}

                {resp.status === "abstained" && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-mono-tech bg-[var(--status-abstained-soft)] text-[var(--status-abstained)] border border-[var(--status-abstained)]/30">
                    Abstained — Insufficient Evidence
                  </span>
                )}

                {resp.status === "not_implemented" && (
                  <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-[11px] font-mono-tech bg-[var(--status-warning-soft)] text-[var(--status-warning)] border border-[var(--status-warning)]/30">
                    Generation Unconfigured
                  </span>
                )}

                {resp.retrieval_method && (
                  <span className="text-[11px] font-mono-tech text-[var(--text-muted)]">
                    via {resp.retrieval_method}
                  </span>
                )}

                {resp.sources.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onInspectTurn(turn.id, "evidence")}
                    className="text-[11px] font-mono-tech text-[var(--accent)] hover:underline cursor-pointer"
                  >
                    {resp.sources.length} passage{resp.sources.length === 1 ? "" : "s"} retrieved
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                {resp.latency?.total_ms !== undefined && resp.latency?.total_ms !== null && (
                  <span className="text-[11px] font-mono-tech text-[var(--text-muted)]">
                    {resp.latency.total_ms.toFixed(1)} ms
                  </span>
                )}
                {resp.answer && (
                  <>
                    <button
                      type="button"
                      onClick={handleSpeak}
                      disabled={isAudioLoading}
                      className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-[11px] font-mono-tech border transition-colors cursor-pointer ${
                        isPlayingAudio
                          ? "bg-[var(--accent-soft)] text-[var(--accent)] border-[var(--accent-border)] animate-pulse"
                          : "text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] border-transparent"
                      }`}
                      title={isPlayingAudio ? "Pause speech audio" : "Listen to answer via Sarvam Bulbul"}
                    >
                      <SpeakerIcon className="w-3.5 h-3.5" />
                      <span>
                        {isAudioLoading ? "Loading..." : isPlayingAudio ? "Playing..." : "Listen"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={handleCopy}
                      className="inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] transition-colors cursor-pointer"
                      title="Copy answer"
                    >
                      {copied ? <CheckIcon /> : <CopyIcon />}
                      <span>{copied ? "Copied" : "Copy"}</span>
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onInspectTurn(turn.id, "pipeline")}
                  className="px-2 py-1 rounded text-[11px] font-mono-tech text-[var(--text-secondary)] hover:text-[var(--text-primary)] bg-[var(--bg-surface)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] transition-colors cursor-pointer"
                >
                  Inspect Trace
                </button>
              </div>
            </div>

            {/* Voice transcript notice if present */}
            {resp.transcript && (
              <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] px-3.5 py-2 text-xs text-[var(--text-secondary)]">
                <span className="font-mono-tech uppercase text-[10px] text-[var(--text-muted)] mr-2">
                  Transcript:
                </span>
                &ldquo;{resp.transcript}&rdquo;
              </div>
            )}

            {/* Answer Prose with Markdown Formatting & Interactive Citations */}
            {resp.answer && resp.answer !== resp.message && (
              <div className="text-[15px] leading-[1.7] text-[var(--text-primary)]">
                <MarkdownAnswer
                  content={resp.answer}
                  totalSources={resp.sources.length}
                  onSelectCitation={(citNum) =>
                    onInspectTurn(turn.id, "evidence", citNum - 1)
                  }
                />
              </div>
            )}

            {/* Diagnostic / Unconfigured / Abstained Message */}
            {resp.message && resp.status !== "completed" && (
              <div className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3 text-[13px] text-[var(--text-secondary)] space-y-2">
                <p>{resp.message}</p>
                {resp.status === "not_implemented" && (
                  <div className="flex flex-wrap gap-3 pt-1 text-xs">
                    <Link
                      href="/settings"
                      className="text-[var(--accent)] hover:underline font-medium"
                    >
                      View .env Provider Setup &rarr;
                    </Link>
                    <Link
                      href="/documents"
                      className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:underline"
                    >
                      Manage Knowledge Base &rarr;
                    </Link>
                  </div>
                )}
              </div>
            )}

            {/* Compact Source Chips Strip */}
            {resp.sources.length > 0 && (
              <div className="pt-2 border-t border-[var(--border-subtle)] flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-mono-tech text-[var(--text-muted)] mr-1">
                  Sources:
                </span>
                {resp.sources.map((src, i) => {
                  const isCited = Boolean(src.metadata?.is_cited);
                  const docId =
                    typeof src.metadata?.parent_document_id === "string"
                      ? src.metadata.parent_document_id
                      : src.passage_id || src.source_id;
                  return (
                    <button
                      key={src.source_id}
                      type="button"
                      onClick={() => onInspectTurn(turn.id, "evidence", i)}
                      className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] font-mono-tech border transition-colors cursor-pointer ${
                        isCited
                          ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--text-primary)]"
                          : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-default)]"
                      }`}
                    >
                      <span className="text-[var(--accent)] font-semibold">[{i + 1}]</span>
                      <span className="truncate max-w-[140px]">{docId}</span>
                      {src.retrieval_score !== undefined && src.retrieval_score !== null && (
                        <span className="text-[var(--text-muted)]">
                          {src.retrieval_score.toFixed(3)}
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </>
        )}
      </div>
      </article>
    </div>
  );
}

