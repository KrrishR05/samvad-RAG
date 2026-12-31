"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ApiClientError,
  createShareLink,
  getPipelineStatus,
  submitTextQuery,
  submitVoiceQuery,
} from "@/lib/api/client";
import type { PipelineStatusResponse, RetrieverStrategy } from "@/types/api";
import { AppShell, type SidebarSessionItem } from "@/components/layout/AppShell";
import { useAuth } from "@/context/AuthContext";
import {
  GUEST_MESSAGES,
  GUEST_QUERY_LIMIT,
  getGuestQueriesUsed,
  isExplicitlyLoggedOut,
  setGuestQueriesUsed,
} from "@/lib/guest";
import { useKnowledgeBase } from "@/context/KnowledgeBaseContext";
import { QueryComposer, type QueryComposerHandle } from "@/components/workspace/QueryComposer";
import {
  ResearchMessage,
  type ResearchTurn,
} from "@/components/workspace/ResearchMessage";
import { InspectorDrawer } from "@/components/workspace/InspectorDrawer";
import { ChatCanvasGrid } from "@/components/workspace/ChatCanvasGrid";
import {
  deleteVoiceBlob,
  listCachedVoiceTurnIds,
  loadVoiceBlob,
  saveVoiceBlob,
} from "@/lib/voiceCache";
import {
  DocumentsIcon,
  InspectorToggleIcon,
  SamvadLogo,
  SamvadWordmark,
} from "@/components/ui/Icons";

interface ResearchSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  turns: ResearchTurn[];
  pinned?: boolean;
}

const SESSIONS_KEY_PREFIX = "samvad_sessions_v1";
const ACTIVE_SESSION_KEY_PREFIX = "samvad_active_session_id_v1";
const PREFS_KEY = "samvad_workbench_prefs_v1";

function getUserSessionsKey(userScope: string): string {
  return `${SESSIONS_KEY_PREFIX}:${userScope}`;
}

function getUserActiveSessionKey(userScope: string): string {
  return `${ACTIVE_SESSION_KEY_PREFIX}:${userScope}`;
}

const STARTER_PROMPTS = [
  "What is SAMVAD and what are its core capabilities?",
  "How does SAMVAD ground answers and enforce strict citations?",
  "What multilingual Indic voice and hybrid retrieval features does SAMVAD support?",
];

function createEmptySession(): ResearchSession {
  const now = new Date().toISOString();
  return {
    id: `sess-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    title: "New Research Session",
    createdAt: now,
    updatedAt: now,
    turns: [],
  };
}

export default function ResearchWorkspacePage() {
  const { user, isReady: authReady, isAuthenticated, openAuthModal } = useAuth();
  const userScope = user?.id ? user.id : "guest";
  const loadedUserScopeRef = useRef<string | null>(null);
  const [guestUsed, setGuestUsed] = useState(0);
  const [loggedOutFlag, setLoggedOutFlag] = useState(false);

  useEffect(() => {
    const syncGuest = () => {
      setGuestUsed(getGuestQueriesUsed());
      setLoggedOutFlag(isExplicitlyLoggedOut());
    };
    syncGuest();
    window.addEventListener("samvad-guest-updated", syncGuest);
    window.addEventListener("storage", syncGuest);
    return () => {
      window.removeEventListener("samvad-guest-updated", syncGuest);
      window.removeEventListener("storage", syncGuest);
    };
  }, [user, authReady]);

  const checkCanQuery = useCallback((): boolean => {
    if (isAuthenticated) return true;
    if (isExplicitlyLoggedOut()) {
      openAuthModal("login", GUEST_MESSAGES.loggedOut);
      return false;
    }
    if (getGuestQueriesUsed() >= GUEST_QUERY_LIMIT) {
      openAuthModal("signup", GUEST_MESSAGES.trialExhausted);
      return false;
    }
    return true;
  }, [isAuthenticated, openAuthModal]);

  const handleAuthGateError = useCallback(
    (err: unknown): boolean => {
      if (
        err instanceof ApiClientError &&
        (err.statusCode === 401 || err.code === "AUTH_REQUIRED")
      ) {
        const isLogout = isExplicitlyLoggedOut();
        if (!isLogout) {
          setGuestQueriesUsed(GUEST_QUERY_LIMIT);
        }
        openAuthModal(
          isLogout ? "login" : "signup",
          err.message || (isLogout ? GUEST_MESSAGES.loggedOut : GUEST_MESSAGES.trialExhausted)
        );
        return true;
      }
      return false;
    },
    [openAuthModal]
  );

  const [sessions, setSessions] = useState<ResearchSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [sessionsHydrated, setSessionsHydrated] = useState(false);

  const { pipelineStatus, totalDocuments, totalChunks } = useKnowledgeBase();
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [inspectedTurnId, setInspectedTurnId] = useState<string | null>(null);
  const [inspectorTab, setInspectorTab] = useState<"evidence" | "pipeline">(
    "evidence"
  );
  const [selectedSourceIdx, setSelectedSourceIdx] = useState<number | null>(
    null
  );
  const [composerQuery, setComposerQuery] = useState("");
  const [defaultStrategy, setDefaultStrategy] =
    useState<RetrieverStrategy>("hybrid");
  const [autoOpenInspector, setAutoOpenInspector] = useState(false);

  const threadEndRef = useRef<HTMLDivElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  // Keep recorded voice blobs in memory + IndexedDB per turnId so failed voice queries survive page reloads
  const composerRef = useRef<QueryComposerHandle>(null);
  const retryVoiceTargetRef = useRef<{ sessionId: string; turnId: string } | null>(null);
  const [isReRecordingRetry, setIsReRecordingRetry] = useState(false);
  const voiceBlobsRef = useRef<Map<string, Blob>>(new Map());
  const [cachedVoiceTurnIds, setCachedVoiceTurnIds] = useState<Record<string, boolean>>({});

  useEffect(() => {
    listCachedVoiceTurnIds().then((ids) => {
      if (ids.length === 0) return;
      setCachedVoiceTurnIds((prev) => {
        const next = { ...prev };
        for (const id of ids) next[id] = true;
        return next;
      });
    });
  }, []);

  const updateScrollButtonVisibility = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) {
      setShowScrollToBottom(false);
      return;
    }
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollToBottom(distanceFromBottom > 120);
  }, []);

  const scrollToBottom = useCallback(() => {
    const el = scrollContainerRef.current;
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
    } else {
      threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
    }
  }, []);

  // Load preferences once on mount
  useEffect(() => {
    try {
      const rawPrefs = window.localStorage.getItem(PREFS_KEY);
      if (rawPrefs) {
        const parsed = JSON.parse(rawPrefs);
        if (
          parsed?.defaultStrategy === "hybrid" ||
          parsed?.defaultStrategy === "dense" ||
          parsed?.defaultStrategy === "lexical"
        ) {
          // Restore client-only preferences after hydration to avoid an SSR mismatch.
          // eslint-disable-next-line react-hooks/set-state-in-effect
          setDefaultStrategy(parsed.defaultStrategy);
        }
        if (typeof parsed?.autoOpenInspector === "boolean") {
          setAutoOpenInspector(parsed.autoOpenInspector);
        }
      }
    } catch {
      // Ignore malformed local prefs
    }
  }, []);

  // Load strictly isolated workspace & sessions whenever the active user changes
  useEffect(() => {
    // Reset client-only session state before loading the new user's workspace.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setSessionsHydrated(false);
    loadedUserScopeRef.current = null;
    retryVoiceTargetRef.current = null;
    setIsReRecordingRetry(false);
    setInspectedTurnId(null);
    setSelectedSourceIdx(null);
    setInspectorOpen(false);
    setComposerQuery("");

    const sessionsKey = getUserSessionsKey(userScope);
    const activeKey = getUserActiveSessionKey(userScope);

    try {
      const raw = window.localStorage.getItem(sessionsKey);
      const savedActiveId = window.localStorage.getItem(activeKey);
      if (raw) {
        const parsed = JSON.parse(raw) as ResearchSession[];
        if (Array.isArray(parsed) && parsed.length > 0) {
          setSessions(parsed);
          const matchedActive = savedActiveId ? parsed.find((s) => s.id === savedActiveId) : null;
          setActiveSessionId(matchedActive ? matchedActive.id : parsed[0].id);
          loadedUserScopeRef.current = userScope;
          setSessionsHydrated(true);
          return;
        }
      }
    } catch {
      // Fall back to fresh empty workspace for this user
    }

    const fresh = createEmptySession();
    setSessions([fresh]);
    setActiveSessionId(fresh.id);
    loadedUserScopeRef.current = userScope;
    setSessionsHydrated(true);
  }, [userScope]);

  // Persist active session ID strictly inside this user's namespace
  useEffect(() => {
    if (!sessionsHydrated || !activeSessionId || loadedUserScopeRef.current !== userScope) return;
    try {
      window.localStorage.setItem(getUserActiveSessionKey(userScope), activeSessionId);
    } catch {
      // Ignore storage errors
    }
  }, [activeSessionId, sessionsHydrated, userScope]);

  // Persist local sessions strictly inside this user's namespace
  useEffect(() => {
    if (!sessionsHydrated || loadedUserScopeRef.current !== userScope) return;
    try {
      const cleanSessions = sessions.map((s) => ({
        ...s,
        turns: s.turns.map((t) => ({ ...t, isLoading: false })),
      }));
      window.localStorage.setItem(getUserSessionsKey(userScope), JSON.stringify(cleanSessions));
    } catch {
      // Ignore storage quota issues
    }
  }, [sessions, sessionsHydrated, userScope]);

  const activeSession = useMemo(
    () => {
      if (!sessionsHydrated) return null;
      return sessions.find((s) => s.id === activeSessionId) ?? sessions[0] ?? null;
    },
    [sessions, activeSessionId, sessionsHydrated]
  );

  useEffect(() => {
    const raf = window.requestAnimationFrame(updateScrollButtonVisibility);
    return () => window.cancelAnimationFrame(raf);
  }, [activeSessionId, activeSession?.turns.length, updateScrollButtonVisibility]);

  const inspectedTurn = useMemo(() => {
    if (!activeSession) return null;
    if (inspectedTurnId) {
      const found = activeSession.turns.find((t) => t.id === inspectedTurnId);
      if (found) return found;
    }
    return activeSession.turns[activeSession.turns.length - 1] ?? null;
  }, [activeSession, inspectedTurnId]);

  const isAnyLoading = Boolean(
    activeSession?.turns.some((t) => t.isLoading)
  );

  const lastActiveSessionIdRef = useRef<string | null>(null);

  const handleNewSession = useCallback(() => {
    if (activeSessionId) {
      lastActiveSessionIdRef.current = activeSessionId;
    }
    const fresh = createEmptySession();
    setSessions((prev) => [fresh, ...prev]);
    setActiveSessionId(fresh.id);
    setInspectedTurnId(null);
    setSelectedSourceIdx(null);
  }, [activeSessionId]);

  const handleSelectSession = useCallback((id: string) => {
    if (activeSessionId && activeSessionId !== id) {
      lastActiveSessionIdRef.current = activeSessionId;
    }
    setActiveSessionId(id);
    setInspectedTurnId(null);
    setSelectedSourceIdx(null);
  }, [activeSessionId]);

  const handleDeleteSession = useCallback(
    (idToDelete: string) => {
      const indexToDelete = sessions.findIndex((s) => s.id === idToDelete);
      const remaining = sessions.filter((s) => s.id !== idToDelete);

      if (remaining.length === 0) {
        // If no research session remains, stay in a fresh new session
        const fresh = createEmptySession();
        setSessions([fresh]);
        setActiveSessionId(fresh.id);
        setInspectedTurnId(null);
        setSelectedSourceIdx(null);
        lastActiveSessionIdRef.current = null;
        return;
      }

      setSessions(remaining);

      // If the deleted session was the currently active one:
      if (activeSessionId === idToDelete) {
        // Revert to the last used research session if it still exists in the remaining list
        const lastUsedId = lastActiveSessionIdRef.current;
        const lastUsedSession =
          lastUsedId && lastUsedId !== idToDelete
            ? remaining.find((s) => s.id === lastUsedId)
            : null;

        // Fallback to the adjacent session in the list
        const fallbackSession =
          remaining[Math.min(Math.max(0, indexToDelete), remaining.length - 1)];

        const targetSession = lastUsedSession || fallbackSession;
        setActiveSessionId(targetSession.id);
        setInspectedTurnId(null);
        setSelectedSourceIdx(null);
      }
    },
    [sessions, activeSessionId]
  );

  const handleTogglePinSession = useCallback((id: string) => {
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...s, pinned: !s.pinned } : s))
    );
  }, []);

  const handleRenameSession = useCallback((id: string, newTitle: string) => {
    const trimmed = newTitle.trim();
    if (!trimmed) return;
    setSessions((prev) =>
      prev.map((s) => (s.id === id ? { ...s, title: trimmed } : s))
    );
  }, []);

  const handleShareSession = useCallback(
    async (id: string) => {
      const target = sessions.find((s) => s.id === id);
      if (!target || target.turns.length === 0) return false;
      try {
        const res = await createShareLink(target.title, target.turns);
        const shareUrl = `${window.location.origin}/share/${res.share_id}`;
        await navigator.clipboard.writeText(shareUrl);
        return true;
      } catch {
        return false;
      }
    },
    [sessions]
  );

  const handleInspectTurn = useCallback(
    (turnId: string, tab: "evidence" | "pipeline" = "evidence", sourceIdx?: number) => {
      setInspectedTurnId(turnId);
      setInspectorTab(tab);
      setSelectedSourceIdx(sourceIdx ?? null);
      setInspectorOpen(true);
    },
    []
  );

  const updateTurnInSession = useCallback(
    (sessionId: string, turnId: string, patch: Partial<ResearchTurn>) => {
      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== sessionId
            ? sess
            : {
              ...sess,
              updatedAt: new Date().toISOString(),
              turns: sess.turns.map((t) =>
                t.id === turnId ? { ...t, ...patch } : t
              ),
            }
        )
      );
    },
    []
  );

  const handleSubmitText = useCallback(
    async ({
      query,
      language,
      strategy,
      topK,
    }: {
      query: string;
      language?: string;
      strategy: RetrieverStrategy;
      topK: number;
    }) => {
      if (!activeSession) return;
      if (!checkCanQuery()) return;
      const sessionId = activeSession.id;
      const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const now = new Date().toISOString();

      const pendingTurn: ResearchTurn = {
        id: turnId,
        query,
        kind: "text",
        language,
        strategy,
        topK,
        createdAt: now,
        isLoading: true,
      };

      setSessions((prev) =>
        prev.map((sess) =>
          sess.id !== sessionId
            ? sess
            : {
              ...sess,
              title:
                sess.turns.length === 0
                  ? query.slice(0, 48) + (query.length > 48 ? "..." : "")
                  : sess.title,
              updatedAt: now,
              turns: [...sess.turns, pendingTurn],
            }
        )
      );
      setInspectedTurnId(turnId);
      setSelectedSourceIdx(null);

      setTimeout(() => {
        threadEndRef.current?.scrollIntoView({ behavior: "smooth" });
      }, 60);

      try {
        const recentHistory = activeSession.turns
          .filter((t) => t.response?.status === "completed" && t.response?.answer)
          .slice(-40)
          .map((t) => ({
            query: t.query,
            answer: t.response?.answer?.slice(0, 1200),
          }));

        const res = await submitTextQuery({
          query,
          language,
          retriever_strategy: strategy,
          top_k: topK,
          history: recentHistory,
        });
        updateTurnInSession(sessionId, turnId, {
          response: res,
          isLoading: false,
        });
        if (autoOpenInspector && res.sources.length > 0) {
          setInspectorTab("evidence");
          setInspectorOpen(true);
        }
      } catch (err) {
        if (handleAuthGateError(err)) {
          setSessions((prev) =>
            prev.map((sess) =>
              sess.id !== sessionId
                ? sess
                : { ...sess, turns: sess.turns.filter((t) => t.id !== turnId) }
            )
          );
          return;
        }
        updateTurnInSession(sessionId, turnId, {
          error:
            err instanceof Error
              ? err.message
              : "Failed to reach SAMVAD backend API.",
          errorStatusCode:
            err instanceof ApiClientError ? err.statusCode : undefined,
          isLoading: false,
        });
      }
    },
    [activeSession, autoOpenInspector, checkCanQuery, handleAuthGateError, updateTurnInSession]
  );

  const handleSubmitVoice = useCallback(
    async (
      blob: Blob,
      language?: string,
      strategy?: RetrieverStrategy,
      topK?: number
    ) => {
      if (!activeSession) return;
      if (!checkCanQuery()) return;
      const retryTarget = retryVoiceTargetRef.current;
      retryVoiceTargetRef.current = null;
      setIsReRecordingRetry(false);

      const sessionId = retryTarget?.sessionId ?? activeSession.id;
      const turnId =
        retryTarget?.turnId ??
        `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
      const now = new Date().toISOString();
      const effectiveStrategy = strategy ?? defaultStrategy;

      voiceBlobsRef.current.set(turnId, blob);
      void saveVoiceBlob(turnId, blob);
      setCachedVoiceTurnIds((prev) => ({ ...prev, [turnId]: true }));

      if (retryTarget) {
        updateTurnInSession(sessionId, turnId, {
          query: "Voice audio recording submitted",
          language,
          strategy: effectiveStrategy,
          topK,
          error: null,
          errorStatusCode: undefined,
          isLoading: true,
        });
      } else {
        const pendingTurn: ResearchTurn = {
          id: turnId,
          query: "Voice audio recording submitted",
          kind: "voice",
          language,
          strategy: effectiveStrategy,
          topK,
          createdAt: now,
          isLoading: true,
        };

        setSessions((prev) =>
          prev.map((sess) =>
            sess.id !== sessionId
              ? sess
              : {
                ...sess,
                title:
                  sess.turns.length === 0 ? "Voice Research Query" : sess.title,
                updatedAt: now,
                turns: [...sess.turns, pendingTurn],
              }
          )
        );
      }
      setInspectedTurnId(turnId);

      try {
        const res = await submitVoiceQuery(
          blob,
          undefined,
          language,
          effectiveStrategy,
          topK
        );
        voiceBlobsRef.current.delete(turnId);
        void deleteVoiceBlob(turnId);
        setCachedVoiceTurnIds((prev) => {
          const next = { ...prev };
          delete next[turnId];
          return next;
        });
        updateTurnInSession(sessionId, turnId, {
          query: res.transcript || "Voice audio query",
          response: res,
          error: null,
          errorStatusCode: undefined,
          isLoading: false,
        });
        if (autoOpenInspector && res.sources.length > 0) {
          setInspectorTab("evidence");
          setInspectorOpen(true);
        }
      } catch (err) {
        if (handleAuthGateError(err)) {
          voiceBlobsRef.current.delete(turnId);
          void deleteVoiceBlob(turnId);
          setSessions((prev) =>
            prev.map((sess) =>
              sess.id !== sessionId
                ? sess
                : { ...sess, turns: sess.turns.filter((t) => t.id !== turnId) }
            )
          );
          return;
        }
        updateTurnInSession(sessionId, turnId, {
          error:
            err instanceof Error
              ? err.message
              : "Failed to submit voice query.",
          errorStatusCode:
            err instanceof ApiClientError ? err.statusCode : undefined,
          isLoading: false,
        });
      }
    },
    [activeSession, autoOpenInspector, checkCanQuery, defaultStrategy, handleAuthGateError, updateTurnInSession]
  );

  const handleRecordAgain = useCallback(
    (turnId: string) => {
      if (!activeSession) return;
      if (!checkCanQuery()) return;
      retryVoiceTargetRef.current = { sessionId: activeSession.id, turnId };
      setIsReRecordingRetry(true);
      composerRef.current?.startRecording();
    },
    [activeSession, checkCanQuery]
  );

  const handleCancelVoiceRetry = useCallback(() => {
    retryVoiceTargetRef.current = null;
    setIsReRecordingRetry(false);
  }, []);

  const handleRetryTurn = useCallback(
    async (turnId: string) => {
      if (!activeSession) return;
      if (!checkCanQuery()) return;
      const sessionId = activeSession.id;
      const turnIdx = activeSession.turns.findIndex((t) => t.id === turnId);
      if (turnIdx === -1) return;
      const turn = activeSession.turns[turnIdx];
      if (turn.isLoading) return;

      if (turn.kind === "voice") {
        const cachedBlob =
          voiceBlobsRef.current.get(turnId) ?? (await loadVoiceBlob(turnId));
        if (!cachedBlob) {
          updateTurnInSession(sessionId, turnId, {
            error:
              "This older voice recording wasn't saved before retry support was added — click Record Again to re-submit.",
            isLoading: false,
          });
          return;
        }
        voiceBlobsRef.current.set(turnId, cachedBlob);

        updateTurnInSession(sessionId, turnId, {
          error: null,
          errorStatusCode: undefined,
          isLoading: true,
        });

        try {
          const res = await submitVoiceQuery(
            cachedBlob,
            undefined,
            turn.language,
            turn.strategy,
            turn.topK
          );
          voiceBlobsRef.current.delete(turnId);
          void deleteVoiceBlob(turnId);
          setCachedVoiceTurnIds((prev) => {
            const next = { ...prev };
            delete next[turnId];
            return next;
          });
          updateTurnInSession(sessionId, turnId, {
            query: res.transcript || "Voice audio query",
            response: res,
            error: null,
            errorStatusCode: undefined,
            isLoading: false,
          });
          if (autoOpenInspector && res.sources.length > 0) {
            setInspectorTab("evidence");
            setInspectorOpen(true);
          }
        } catch (err) {
          if (handleAuthGateError(err)) {
            updateTurnInSession(sessionId, turnId, { isLoading: false });
            return;
          }
          updateTurnInSession(sessionId, turnId, {
            error:
              err instanceof Error
                ? err.message
                : "Failed to submit voice query.",
            errorStatusCode:
              err instanceof ApiClientError ? err.statusCode : undefined,
            isLoading: false,
          });
        }
        return;
      }

      // Text query retry in place (preserve history from prior turns only)
      updateTurnInSession(sessionId, turnId, {
        error: null,
        errorStatusCode: undefined,
        isLoading: true,
      });

      try {
        const priorHistory = activeSession.turns
          .slice(0, turnIdx)
          .filter((t) => t.response?.status === "completed" && t.response?.answer)
          .slice(-40)
          .map((t) => ({
            query: t.query,
            answer: t.response?.answer?.slice(0, 1200),
          }));

        const res = await submitTextQuery({
          query: turn.query,
          language: turn.language,
          retriever_strategy: turn.strategy,
          top_k: turn.topK ?? 5,
          history: priorHistory,
        });
        updateTurnInSession(sessionId, turnId, {
          response: res,
          error: null,
          errorStatusCode: undefined,
          isLoading: false,
        });
        if (autoOpenInspector && res.sources.length > 0) {
          setInspectorTab("evidence");
          setInspectorOpen(true);
        }
      } catch (err) {
        if (handleAuthGateError(err)) {
          updateTurnInSession(sessionId, turnId, { isLoading: false });
          return;
        }
        updateTurnInSession(sessionId, turnId, {
          error:
            err instanceof Error
              ? err.message
              : "Failed to reach SAMVAD backend API.",
          errorStatusCode:
            err instanceof ApiClientError ? err.statusCode : undefined,
          isLoading: false,
        });
      }
    },
    [activeSession, autoOpenInspector, checkCanQuery, handleAuthGateError, updateTurnInSession]
  );

  const sidebarSessions: SidebarSessionItem[] = useMemo(
    () => {
      if (!sessionsHydrated) return [];
      return sessions
        .filter((s) => s.turns.length > 0 || s.id === activeSession?.id)
        .map((s) => ({
          id: s.id,
          title: s.title,
          updatedAt: s.updatedAt,
          messageCount: s.turns.length,
          pinned: s.pinned,
        }));
    },
    [sessions, activeSession?.id, sessionsHydrated]
  );

  return (
    <AppShell
      pageTitle={activeSession?.title || "Research Workspace"}
      sessions={sidebarSessions}
      activeSessionId={activeSession?.id ?? null}
      onNewSession={handleNewSession}
      onSelectSession={handleSelectSession}
      onDeleteSession={handleDeleteSession}
      onTogglePinSession={handleTogglePinSession}
      onRenameSession={handleRenameSession}
      onShareSession={handleShareSession}
      pipelineStatus={pipelineStatus}
      headerActions={
        <div className="flex items-center gap-2">
          {pipelineStatus && (() => {
            const indexedDocs = pipelineStatus.indexed_documents;
            const indexedChunks = Math.max(pipelineStatus.indexed_chunks, totalChunks);
            const hasUnindexed = totalDocuments > indexedDocs;
            const docLabel = hasUnindexed
              ? `${indexedDocs}/${totalDocuments} docs`
              : `${indexedDocs} docs`;
            return (
              <Link
                href="/documents"
                title={
                  hasUnindexed
                    ? `${totalDocuments - indexedDocs} document(s) pending or failed indexing — click to inspect Knowledge Base`
                    : `${indexedDocs} indexed document(s), ${indexedChunks} searchable chunk(s)`
                }
                className="hidden sm:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-xs font-mono-tech bg-[var(--bg-surface)] text-[var(--text-secondary)] border border-[var(--border-subtle)] hover:border-[var(--border-default)] transition-colors"
              >
                <span suppressHydrationWarning>{docLabel}</span>
                <span className="text-[var(--text-muted)]">/</span>
                <span suppressHydrationWarning>{indexedChunks} chunks</span>
              </Link>
            );
          })()}
          <button
            type="button"
            onClick={() => setInspectorOpen((prev) => !prev)}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs font-medium border transition-colors cursor-pointer ${inspectorOpen
                ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--text-primary)]"
                : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
          >
            <InspectorToggleIcon className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Inspector</span>
          </button>
        </div>
      }
    >
      {/* Center Research Column */}
      <div className="flex-1 min-w-0 flex flex-col h-full relative">
        {/* Central Conversation Canvas with Technical Grid & Floating Diamond Particles */}
        <div className="flex-1 min-h-0 relative overflow-hidden">
          {/* Confined animated background */}
          <ChatCanvasGrid />

          {/* Scrolling Conversation Content */}
          <div
            ref={scrollContainerRef}
            onScroll={updateScrollButtonVisibility}
            className="absolute inset-0 overflow-y-auto px-4 py-6 z-10"
          >
            <div className="max-w-3xl mx-auto">
            {!sessionsHydrated ? (
              <div className="py-20 flex flex-col items-center justify-center gap-3">
                <div className="w-6 h-6 border-2 border-[var(--accent)] border-t-transparent rounded-full animate-spin" />
                <span className="text-xs font-mono-tech text-[var(--text-muted)]">Loading session...</span>
              </div>
            ) : !activeSession || activeSession.turns.length === 0 ? (
              <div className="py-10 sm:py-16 space-y-8">
                {/* Editorial Welcome Header */}
                <div className="space-y-4">
                  <div className="inline-flex flex-wrap items-center gap-2.5 sm:gap-3 px-4 py-2 rounded-full bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-xs font-mono-tech text-[var(--text-secondary)] shadow-xs">
                    <SamvadLogo className="w-5 h-5 shrink-0" />
                    <SamvadWordmark className="h-[13.5px] w-auto shrink-0" />
                    <span className="inline-flex items-center gap-1.5 leading-none">
                      <span className="text-[var(--text-muted)]">&mdash;</span>
                      <span className="text-[var(--accent)] font-semibold">Intelligence</span>
                      <span className="text-[var(--text-secondary)] font-medium">Through</span>
                      <span className="text-[var(--brand-mint)] font-semibold">Evidence</span>
                    </span>
                  </div>
                  <h2 className="font-display font-semibold text-2xl sm:text-3xl tracking-tight text-[var(--text-primary)] leading-tight">
                    Evidence-grounded answers across <span className="text-[var(--accent)]">multilingual documents</span>.
                  </h2>
                  <p className="text-sm sm:text-[15px] text-[var(--text-secondary)] leading-relaxed max-w-2xl">
                    Query your knowledge base using hybrid Reciprocal Rank Fusion (BM25 + dense vector search), inspect retrieved source passages with clickable citations, and audit every pipeline stage in real time.
                  </p>
                </div>

                {/* Workspace Readiness: Navigate through document upload */}
                <div className="rounded-xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-4 space-y-3">
                  <p className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                    Workspace Readiness
                  </p>
                  <Link
                    href="/documents"
                    className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5 hover:border-[var(--accent-border)] hover:bg-[var(--bg-hover)] transition-all flex items-center justify-between gap-3 group"
                  >
                    <div className="flex items-start gap-3 min-w-0">
                      <DocumentsIcon className="w-5 h-5 text-[var(--accent)] shrink-0 mt-0.5" />
                      <div>
                        <p className="font-medium text-[var(--text-primary)] group-hover:text-[var(--accent)] transition-colors">
                          Upload Documents to Index
                        </p>
                        <p className="text-xs text-[var(--text-muted)] mt-0.5">
                          PDF, DOCX, Markdown, TXT, HTML, JSON, JSONL, and CSV supported.
                        </p>
                      </div>
                    </div>
                    <span className="shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] group-hover:bg-[var(--accent)] group-hover:text-white transition-all">
                      Upload Documents &rarr;
                    </span>
                  </Link>
                </div>

                {/* Starter Prompts */}
                <div className="space-y-2.5">
                  <p className="text-[11px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                    Starter Queries
                  </p>
                  <div className="grid grid-cols-1 gap-2">
                    {STARTER_PROMPTS.map((prompt) => (
                      <button
                        key={prompt}
                        type="button"
                        onClick={() => {
                          setComposerQuery(prompt);
                          handleSubmitText({
                            query: prompt,
                            strategy: defaultStrategy,
                            topK: 5,
                          });
                        }}
                        className="group flex items-center justify-between text-left px-4 py-3 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-panel)] hover:bg-[var(--bg-surface)] hover:border-[var(--accent-border)] text-[13px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-all cursor-pointer shadow-xs"
                      >
                        <span>{prompt}</span>
                        <span className="text-xs text-[var(--accent)] opacity-0 group-hover:opacity-100 transition-opacity ml-2 shrink-0">
                          Run &rarr;
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-5">
                {activeSession.turns.map((turn) => (
                  <ResearchMessage
                    key={turn.id}
                    turn={turn}
                    isInspected={inspectedTurn?.id === turn.id}
                    onInspectTurn={handleInspectTurn}
                    onRetryTurn={handleRetryTurn}
                    onRecordAgain={handleRecordAgain}
                    canRetry={turn.kind === "text" || Boolean(cachedVoiceTurnIds[turn.id])}
                  />
                ))}
                <div ref={threadEndRef} />
              </div>
            )}
            </div>
          </div>

          {/* Floating Scroll-to-Bottom Button (ChatGPT-style) */}
          {showScrollToBottom && activeSession && activeSession.turns.length > 0 && (
            <button
              type="button"
              onClick={scrollToBottom}
              aria-label="Scroll to bottom"
              title="Scroll to bottom"
              className="absolute bottom-4 left-1/2 -translate-x-1/2 z-20 w-9 h-9 rounded-full bg-[var(--bg-panel)]/95 backdrop-blur-md border border-[var(--border-strong)] text-[var(--text-primary)] shadow-lg hover:border-[var(--accent-border)] hover:text-[var(--accent)] hover:bg-[var(--bg-surface)] transition-all flex items-center justify-center cursor-pointer active:scale-95"
            >
              <svg
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="w-4 h-4"
              >
                <line x1="12" y1="5" x2="12" y2="19" />
                <polyline points="19 12 12 19 5 12" />
              </svg>
            </button>
          )}
        </div>

        {/* Subtle Guest Preview / Signed-Out Status Line */}
        {authReady && !isAuthenticated && (loggedOutFlag || guestUsed > 0) && (
          <div className="px-4 sm:px-6 pt-2 flex justify-center">
            <div className="max-w-3xl w-full flex items-center justify-between gap-3 px-3.5 py-2 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)]/30 text-[11.5px] text-[var(--text-secondary)]">
              <span className="truncate">
                {loggedOutFlag
                  ? "Signed out — log in again to continue using SAMVAD."
                  : guestUsed >= GUEST_QUERY_LIMIT
                  ? "You've used your 2 free preview queries."
                  : `${GUEST_QUERY_LIMIT - guestUsed} of ${GUEST_QUERY_LIMIT} free preview queries remaining.`}
              </span>
              <button
                type="button"
                onClick={() =>
                  openAuthModal(
                    loggedOutFlag ? "login" : "signup",
                    loggedOutFlag
                      ? GUEST_MESSAGES.loggedOut
                      : guestUsed >= GUEST_QUERY_LIMIT
                      ? GUEST_MESSAGES.trialExhausted
                      : "Create a free account for full access, document uploads, and BYOK."
                  )
                }
                className="shrink-0 font-semibold text-[var(--accent)] hover:text-[var(--accent-hover)] underline underline-offset-2 cursor-pointer"
              >
                {loggedOutFlag ? "Log in" : "Sign up free"}
              </button>
            </div>
          </div>
        )}

        {/* Query Composer */}
        <QueryComposer
          ref={composerRef}
          query={composerQuery}
          onQueryChange={setComposerQuery}
          onSubmitText={handleSubmitText}
          onSubmitVoice={handleSubmitVoice}
          onCancelVoice={handleCancelVoiceRetry}
          reRecordLabel={
            isReRecordingRetry
              ? "Re-recording voice query to retry... speak now"
              : null
          }
          disabled={isAnyLoading}
          defaultStrategy={defaultStrategy}
        />
      </div>

      {/* Right Evidence & Pipeline Inspector */}
      <InspectorDrawer
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        turn={inspectedTurn}
        activeTab={inspectorTab}
        onTabChange={setInspectorTab}
        selectedSourceIndex={selectedSourceIdx}
        onSelectSourceIndex={setSelectedSourceIdx}
      />
    </AppShell>
  );
}
