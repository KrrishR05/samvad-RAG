"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "@/components/layout/ThemeProvider";

interface ShortcutItem {
  id: string;
  label: string;
  description: string;
  keys: string[];
  action: () => void;
}

interface CommandPaletteModalProps {
  onNewSession: () => void;
  onToggleSidebar: () => void;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    tag === "select" ||
    target.isContentEditable
  );
}

export function CommandPaletteModal({
  onNewSession,
  onToggleSidebar,
}: CommandPaletteModalProps) {
  const router = useRouter();
  const { toggleTheme } = useTheme();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);
  const gChordRef = useRef<number | null>(null);

  const items: ShortcutItem[] = useMemo(
    () => [
      {
        id: "new-session",
        label: "New Research Session",
        description: "Start a fresh query thread",
        keys: ["Alt", "N"],
        action: () => {
          onNewSession();
          setOpen(false);
        },
      },
      {
        id: "focus-composer",
        label: "Focus Query Box",
        description: "Jump straight to typing your question",
        keys: ["/"],
        action: () => {
          setOpen(false);
          const composer = document.querySelector<HTMLTextAreaElement>(
            "textarea[placeholder*='research question'], textarea"
          );
          if (composer) {
            composer.focus();
          } else {
            router.push("/");
          }
        },
      },
      {
        id: "toggle-sidebar",
        label: "Toggle Sidebar",
        description: "Expand or collapse navigation rail",
        keys: ["Ctrl", "B"],
        action: () => {
          onToggleSidebar();
          setOpen(false);
        },
      },
      {
        id: "toggle-theme",
        label: "Toggle Dark / Light Theme",
        description: "Switch between Obsidian dark and Stone light",
        keys: ["Ctrl", "Shift", "L"],
        action: () => {
          toggleTheme();
          setOpen(false);
        },
      },
      {
        id: "go-workspace",
        label: "Go to Workspace",
        description: "Main research chat & voice canvas",
        keys: ["G", "W"],
        action: () => {
          router.push("/");
          setOpen(false);
        },
      },
      {
        id: "go-docs",
        label: "Go to Knowledge Base",
        description: "Upload & manage indexed documents",
        keys: ["G", "D"],
        action: () => {
          router.push("/documents");
          setOpen(false);
        },
      },
      {
        id: "go-arch",
        label: "Go to Pipeline Explorer",
        description: "Inspect live 8-stage RAG topology",
        keys: ["G", "P"],
        action: () => {
          router.push("/architecture");
          setOpen(false);
        },
      },
      {
        id: "go-analytics",
        label: "Go to Analytics",
        description: "View P50/P70/P100 latency telemetry",
        keys: ["G", "A"],
        action: () => {
          router.push("/analytics");
          setOpen(false);
        },
      },
      {
        id: "go-settings",
        label: "Go to Account & Settings",
        description: "Profile, BYOK keys, Pro waitlist, Danger Zone",
        keys: ["G", "S"],
        action: () => {
          router.push("/settings?tab=account");
          setOpen(false);
        },
      },
    ],
    [onNewSession, onToggleSidebar, router, toggleTheme]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        i.label.toLowerCase().includes(q) ||
        i.description.toLowerCase().includes(q)
    );
  }, [items, query]);

  useEffect(() => {
    const openPalette = () => {
      setQuery("");
      setOpen(true);
    };
    window.addEventListener("samvad-open-shortcuts", openPalette);

    const onKeyDown = (e: KeyboardEvent) => {
      // Browser autofill / IME events can fire keydown with e.key undefined
      if (typeof e.key !== "string" || !e.key) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();

      // Ctrl/Cmd + K -> Command & Shortcuts palette
      if (mod && key === "k") {
        e.preventDefault();
        setQuery("");
        setOpen((prev) => !prev);
        return;
      }

      // Escape closes palette
      if (e.key === "Escape" && open) {
        e.preventDefault();
        setOpen(false);
        return;
      }

      // Ctrl/Cmd + B -> Toggle sidebar
      if (mod && key === "b") {
        e.preventDefault();
        onToggleSidebar();
        return;
      }

      // Ctrl/Cmd + Shift + L -> Toggle theme
      if (mod && e.shiftKey && key === "l") {
        e.preventDefault();
        toggleTheme();
        return;
      }

      // Alt + N or Ctrl+Shift+O -> New Research Session
      if ((e.altKey && key === "n") || (mod && e.shiftKey && key === "o")) {
        e.preventDefault();
        onNewSession();
        return;
      }

      // Non-input single-key shortcuts & G-chord navigation
      if (!isEditableTarget(e.target) && !mod && !e.altKey) {
        if (gChordRef.current && Date.now() - gChordRef.current < 900) {
          const chordMap: Record<string, string> = {
            w: "/",
            d: "/documents",
            p: "/architecture",
            a: "/analytics",
            s: "/settings?tab=account",
          };
          const dest = chordMap[key];
          if (dest) {
            e.preventDefault();
            gChordRef.current = null;
            router.push(dest);
            return;
          }
          gChordRef.current = null;
        }

        if (key === "g" && !e.shiftKey) {
          gChordRef.current = Date.now();
          return;
        }

        if (e.key === "/") {
          e.preventDefault();
          const composer = document.querySelector<HTMLTextAreaElement>(
            "textarea[placeholder*='research question'], textarea"
          );
          composer?.focus();
        } else if (e.key === "?") {
          e.preventDefault();
          setQuery("");
          setOpen(true);
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("samvad-open-shortcuts", openPalette);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [onNewSession, onToggleSidebar, open, router, toggleTheme]);

  useEffect(() => {
    if (open) {
      window.setTimeout(() => inputRef.current?.focus(), 20);
    }
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-150"
      onClick={() => setOpen(false)}
    >
      <div
        className="w-full max-w-lg rounded-2xl border border-[var(--border-strong)] bg-[var(--bg-panel)] shadow-2xl overflow-hidden text-[var(--text-primary)]"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          <svg
            className="w-4 h-4 text-[var(--accent)] shrink-0"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <circle cx="11" cy="11" r="8" />
            <line x1="21" y1="21" x2="16.65" y2="16.65" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Type a command or search shortcuts..."
            className="w-full bg-transparent text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none focus-visible:ring-1 focus-visible:ring-[var(--accent)] rounded-sm"
          />
          <kbd className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-panel)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
            Esc
          </kbd>
        </div>

        <div className="max-h-[360px] overflow-y-auto p-2 space-y-0.5">
          {filtered.length === 0 ? (
            <p className="text-xs text-[var(--text-muted)] text-center py-8">
              No matching commands found.
            </p>
          ) : (
            filtered.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={item.action}
                className="w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-xl hover:bg-[var(--accent-soft)] hover:text-[var(--text-primary)] text-left transition-colors cursor-pointer group"
              >
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                    {item.label}
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate">
                    {item.description}
                  </div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {item.keys.map((k) => (
                    <kbd
                      key={k}
                      className="text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-secondary)]"
                    >
                      {k}
                    </kbd>
                  ))}
                </div>
              </button>
            ))
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-surface)]/60 flex items-center justify-between text-[10px] font-mono-tech text-[var(--text-muted)]">
          <span>Press Ctrl+K or ? anytime</span>
          <span>SAMVAD Quick Actions</span>
        </div>
      </div>
    </div>
  );
}
