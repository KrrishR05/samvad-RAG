"use client";

import React, { startTransition, Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { getPipelineStatus, healthCheck, verifyByokCredentials } from "@/lib/api/client";
import type {
  HealthResponse,
  PipelineStatusResponse,
  RetrieverStrategy,
} from "@/types/api";
import { AppShell } from "@/components/layout/AppShell";
import { useTheme } from "@/components/layout/ThemeProvider";
import { useAuth } from "@/context/AuthContext";
import { getUserInitials, getWaitlistStatus, joinProWaitlist } from "@/lib/api/auth";
import {
  BYOK_PROVIDERS,
  clearByokConfig,
  DEFAULT_BYOK_CONFIG,
  detectKeyProviderMismatch,
  hasActiveByokLlm,
  loadByokConfig,
  resolveActiveLlmDisplay,
  saveByokConfig,
  type ByokConfig,
  type ByokProvider,
} from "@/lib/byok";

const PREFS_KEY = "samvad_workbench_prefs_v1";

type SettingsTab = "general" | "account" | "plan" | "diagnostics";

export default function SettingsPage() {
  return (
    <Suspense fallback={<div className="p-8 text-center text-xs">Loading settings...</div>}>
      <SettingsContent />
    </Suspense>
  );
}

function SettingsContent() {
  const { theme, setTheme } = useTheme();
  const { user, token, isAuthenticated, openAuthModal, logout, updateProfile, setPassword, deleteAccount } = useAuth();
  const searchParams = useSearchParams();

  const [activeTab, setActiveTab] = useState<SettingsTab>("general");
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [status, setStatus] = useState<PipelineStatusResponse | null>(null);
  const [defaultStrategy, setDefaultStrategy] = useState<RetrieverStrategy>("hybrid");
  const [autoOpenInspector, setAutoOpenInspector] = useState(true);
  const [savedNotice, setSavedNotice] = useState(false);

  // Edit profile state
  const [editName, setEditName] = useState(user?.name || "");
  const [nameSaved, setNameSaved] = useState(false);
  const [nameError, setNameError] = useState<string | null>(null);
  // Password setting / change state
  const [currentPw, setCurrentPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [confirmNewPw, setConfirmNewPw] = useState("");
  const [showPwFields, setShowPwFields] = useState(false);
  const [pwLoading, setPwLoading] = useState(false);
  const [pwSaved, setPwSaved] = useState(false);
  const [pwError, setPwError] = useState<string | null>(null);
  // Danger zone (GitHub-style password-confirmed account deletion modal)
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeletePw, setShowDeletePw] = useState(false);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [waitlistNotice, setWaitlistNotice] = useState(false);
  const [onWaitlist, setOnWaitlist] = useState(false);
  const [waitlistPos, setWaitlistPos] = useState<number | null>(null);
  const [waitlistMsg, setWaitlistMsg] = useState<string | null>(null);
  const [waitlistLoading, setWaitlistLoading] = useState(false);

  // BYOK (Bring Your Own Key) state
  const [byok, setByok] = useState<ByokConfig>({ ...DEFAULT_BYOK_CONFIG });
  const [savedByokSnapshot, setSavedByokSnapshot] = useState<ByokConfig>({ ...DEFAULT_BYOK_CONFIG });
  const [showLlmKey, setShowLlmKey] = useState(false);
  const [showSarvamKey, setShowSarvamKey] = useState(false);
  const [byokNotice, setByokNotice] = useState<"saved" | "reset" | null>(null);
  const [byokError, setByokError] = useState<string | null>(null);
  const [byokVerifying, setByokVerifying] = useState(false);

  useEffect(() => {
    const tabParam = searchParams.get("tab") as SettingsTab;
    if (tabParam && ["general", "account", "plan", "diagnostics"].includes(tabParam)) {
      startTransition(() => setActiveTab(tabParam));
    }
  }, [searchParams]);

  useEffect(() => {
    if (user?.name) {
      startTransition(() => setEditName(user.name));
    }
    if (user?.email) {
      getWaitlistStatus(user.email)
        .then((res) => {
          if (res.on_waitlist) {
            setOnWaitlist(true);
            setWaitlistPos(res.position ?? null);
          }
        })
        .catch(() => {});
    }
  }, [user]);

  const refreshDiagnostics = () => {
    Promise.allSettled([healthCheck(), getPipelineStatus()]).then(
      ([h, p]) => {
        if (h.status === "fulfilled") setHealth(h.value);
        if (p.status === "fulfilled") setStatus(p.value);
      }
    );
  };

  useEffect(() => {
    refreshDiagnostics();
    window.addEventListener("samvad-byok-updated", refreshDiagnostics);

    const id = window.setTimeout(() => {
      const loaded = loadByokConfig();
      setByok(loaded);
      setSavedByokSnapshot(loaded);
      try {
        const raw = window.localStorage.getItem(PREFS_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (
            parsed?.defaultStrategy === "hybrid" ||
            parsed?.defaultStrategy === "dense" ||
            parsed?.defaultStrategy === "lexical"
          ) {
            setDefaultStrategy(parsed.defaultStrategy);
          }
          if (typeof parsed?.autoOpenInspector === "boolean") {
            setAutoOpenInspector(parsed.autoOpenInspector);
          }
        }
      } catch {
        // Ignore storage errors
      }
    }, 0);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener("samvad-byok-updated", refreshDiagnostics);
    };
  }, []);

  const savePrefs = (
    nextStrategy: RetrieverStrategy,
    nextAutoOpen: boolean
  ) => {
    setDefaultStrategy(nextStrategy);
    setAutoOpenInspector(nextAutoOpen);
    try {
      window.localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({
          defaultStrategy: nextStrategy,
          autoOpenInspector: nextAutoOpen,
        })
      );
      setSavedNotice(true);
      setTimeout(() => setSavedNotice(false), 1500);
    } catch {
      // Ignore
    }
  };

  const handleSaveName = async () => {
    if (!editName.trim() || !user) return;
    setNameError(null);
    try {
      await updateProfile({ name: editName.trim() });
      setNameSaved(true);
      setTimeout(() => setNameSaved(false), 2000);
    } catch (err) {
      setNameError(err instanceof Error ? err.message : "Could not update display name.");
    }
  };

  const userHasPassword = user?.has_password ?? user?.provider === "email";

  const handleSavePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setPwError(null);
    setPwSaved(false);

    if (userHasPassword && !currentPw) {
      setPwError("Please enter your current password.");
      return;
    }
    if (newPw.length < 8) {
      setPwError("New password must be at least 8 characters long.");
      return;
    }
    if (newPw !== confirmNewPw) {
      setPwError("New passwords do not match.");
      return;
    }

    setPwLoading(true);
    try {
      await setPassword({
        current_password: userHasPassword ? currentPw : undefined,
        new_password: newPw,
      });
      setCurrentPw("");
      setNewPw("");
      setConfirmNewPw("");
      setPwSaved(true);
      setTimeout(() => setPwSaved(false), 3000);
    } catch (err) {
      setPwError(err instanceof Error ? err.message : "Could not update password.");
    } finally {
      setPwLoading(false);
    }
  };

  const handleDeleteAccount = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    setDeleteError(null);

    if (!userHasPassword) {
      setDeleteError("Please set an account password in the Password section before deleting your account.");
      return;
    }
    if (!deletePassword.trim()) {
      setDeleteError("Please enter your account password to confirm deletion.");
      return;
    }

    setDeleteLoading(true);
    try {
      await deleteAccount({ password: deletePassword });
      setDeleteOpen(false);
      setDeletePassword("");
      window.location.href = "/";
    } catch (err) {
      setDeleteError(err instanceof Error ? err.message : "Incorrect password. Your account was not deleted.");
    } finally {
      setDeleteLoading(false);
    }
  };

  const selectedByokMeta =
    BYOK_PROVIDERS.find((p) => p.id === byok.provider) ?? BYOK_PROVIDERS[0];
  const isByokActive = hasActiveByokLlm(savedByokSnapshot);
  const activeLlmDisplay = resolveActiveLlmDisplay(status, savedByokSnapshot);
  const mismatchProviderId = detectKeyProviderMismatch(byok.provider, byok.apiKey);
  const mismatchMeta = mismatchProviderId
    ? BYOK_PROVIDERS.find((p) => p.id === mismatchProviderId) ?? null
    : null;
  const missingRequiredKey =
    byok.provider !== "default" &&
    selectedByokMeta.requiresKey &&
    !byok.apiKey.trim();
  const missingModel = byok.provider !== "default" && !byok.model.trim();
  const canSaveByok =
    !byokVerifying &&
    !missingRequiredKey &&
    !missingModel &&
    !mismatchProviderId;

  const handleSelectByokProvider = (provider: ByokProvider) => {
    const meta = BYOK_PROVIDERS.find((p) => p.id === provider);
    setByokError(null);
    setByok((prev) => ({
      ...prev,
      provider,
      model: meta?.defaultModel ?? "",
      baseUrl: meta?.defaultBaseUrl ?? "",
    }));
  };

  const handleSwitchToDetectedProvider = (targetProvider: ByokProvider) => {
    const meta = BYOK_PROVIDERS.find((p) => p.id === targetProvider);
    setByokError(null);
    setByok((prev) => ({
      ...prev,
      provider: targetProvider,
      model: meta?.defaultModel ?? "",
      baseUrl: meta?.defaultBaseUrl ?? "",
    }));
  };

  const handleSaveByok = async (e: React.FormEvent) => {
    e.preventDefault();
    setByokError(null);

    if (missingRequiredKey) {
      setByokError(`Please enter your ${selectedByokMeta.label} API key before saving.`);
      return;
    }
    if (mismatchProviderId && mismatchMeta) {
      setByokError(
        `API key mismatch: this looks like a ${mismatchMeta.label} key, not ${selectedByokMeta.label}.`
      );
      return;
    }
    if (missingModel) {
      setByokError("Please enter a valid model name.");
      return;
    }

    const cleaned: ByokConfig = {
      ...byok,
      apiKey: byok.apiKey.trim(),
      model: byok.model.trim(),
      baseUrl: byok.baseUrl.trim(),
      sarvamApiKey: byok.sarvamApiKey.trim(),
    };

    if (cleaned.provider !== "default") {
      setByokVerifying(true);
      try {
        await verifyByokCredentials({
          provider: cleaned.provider,
          api_key: cleaned.apiKey,
          model: cleaned.model,
          base_url: cleaned.baseUrl,
        });
      } catch (err) {
        setByokError(
          err instanceof Error
            ? err.message
            : "Could not verify your API key with the selected provider."
        );
        setByokVerifying(false);
        return;
      }
      setByokVerifying(false);
    }

    saveByokConfig(cleaned);
    setByok(cleaned);
    setSavedByokSnapshot(cleaned);
    setByokNotice("saved");
    setTimeout(() => setByokNotice(null), 2500);
  };

  const handleResetByok = () => {
    clearByokConfig();
    setByokError(null);
    setByok({ ...DEFAULT_BYOK_CONFIG });
    setSavedByokSnapshot({ ...DEFAULT_BYOK_CONFIG });
    setByokNotice("reset");
    setTimeout(() => setByokNotice(null), 2200);
  };

  const handleWaitlistClick = async () => {
    if (!user?.email) {
      openAuthModal("login");
      return;
    }
    setWaitlistLoading(true);
    try {
      const res = await joinProWaitlist(user.email, user.name);
      setOnWaitlist(true);
      setWaitlistPos(res.position);
      setWaitlistMsg(res.message);
      setWaitlistNotice(true);
      setTimeout(() => setWaitlistNotice(false), 8000);
    } catch (err: unknown) {
      if (err instanceof Error) {
        setWaitlistMsg(err.message);
      }
    } finally {
      setWaitlistLoading(false);
    }
  };

  const getInitials = (name: string) => getUserInitials(name);

  return (
    <AppShell pageTitle="Settings & Preferences" pipelineStatus={status}>
      <main className="flex-1 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-3xl mx-auto space-y-6">
          {/* Header Title */}
          <div>
            <h2 className="font-display font-semibold text-xl text-[var(--text-primary)]">
              SAMVAD Settings
            </h2>
            <p className="text-sm text-[var(--text-secondary)] mt-1">
              Manage your personal account, research preferences, subscription tier, and system diagnostics.
            </p>
          </div>

          {/* Settings Tabs (ChatGPT & Gemini style) */}
          <div className="flex items-center gap-1.5 border-b border-[var(--border-subtle)] pb-2 overflow-x-auto">
            <button
              type="button"
              onClick={() => setActiveTab("general")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "general"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              General & UI
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("account")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "account"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Account & Profile
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("plan")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "plan"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Subscription & Plan
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("diagnostics")}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer shrink-0 ${
                activeTab === "diagnostics"
                  ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold"
                  : "text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
              }`}
            >
              Backend & Models
            </button>
          </div>

          {/* TAB 1: GENERAL & UI */}
          {activeTab === "general" && (
            <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                  Interface Preferences (Browser Local)
                </h3>
                {savedNotice && (
                  <span className="text-[11px] font-mono-tech text-[var(--status-success)]">
                    Saved
                  </span>
                )}
              </div>

              <div className="flex items-center justify-between gap-4 py-2 border-b border-[var(--border-subtle)]">
                <div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Color Theme
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Switch between dark research terminal and warm stone light mode.
                  </p>
                </div>
                <div className="inline-flex rounded-md bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-0.5">
                  {(["dark", "light"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      onClick={() => setTheme(mode)}
                      className={`px-3 py-1 rounded text-xs font-medium capitalize transition-colors cursor-pointer ${
                        theme === mode
                          ? "bg-[var(--accent)] text-white font-semibold shadow-xs"
                          : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                      }`}
                    >
                      {mode}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-4 py-2 border-b border-[var(--border-subtle)]">
                <div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Default Retrieval Strategy
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Initial retrieval mode selected in the Research Workspace composer.
                  </p>
                </div>
                <select
                  value={defaultStrategy}
                  onChange={(e) =>
                    savePrefs(
                      e.target.value as RetrieverStrategy,
                      autoOpenInspector
                    )
                  }
                  className="px-3 py-1.5 rounded-md text-xs font-mono-tech bg-[var(--bg-surface)] text-[var(--text-primary)] border border-[var(--border-subtle)] focus:outline-none"
                >
                  <option value="hybrid">hybrid (RRF)</option>
                  <option value="dense">dense</option>
                  <option value="lexical">lexical (BM25)</option>
                </select>
              </div>

              <div className="flex items-center justify-between gap-4 pt-1">
                <div>
                  <p className="text-sm font-medium text-[var(--text-primary)]">
                    Auto-Open Evidence Inspector
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Open the right Evidence drawer automatically when passages are retrieved.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    savePrefs(defaultStrategy, !autoOpenInspector)
                  }
                  className={`px-3 py-1.5 rounded-md text-xs font-mono-tech border transition-colors cursor-pointer ${
                    autoOpenInspector
                      ? "bg-[var(--accent-soft)] border-[var(--accent-border)] text-[var(--accent)]"
                      : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-muted)]"
                  }`}
                >
                  {autoOpenInspector ? "enabled" : "disabled"}
                </button>
              </div>
            </section>
          )}

          {/* TAB 2: ACCOUNT & PROFILE */}
          {activeTab === "account" && (
            <div className="space-y-5">
              {/* Profile Card */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                    Personal Account
                  </h3>
                  {nameSaved && (
                    <span className="text-[11px] font-mono-tech text-[var(--status-success)]">
                      Name updated!
                    </span>
                  )}
                </div>

                {user ? (
                  <div className="space-y-4">
                    {/* Avatar & Identifiers */}
                    <div className="flex items-center gap-4 pb-4 border-b border-[var(--border-subtle)]">
                      <div className="w-14 h-14 rounded-full bg-gradient-to-tr from-[#EA4335] via-[#FBBC05] to-[#8b5cf6] flex items-center justify-center text-white font-bold text-lg shadow-md shrink-0">
                        {getInitials(user.name)}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="font-semibold text-base text-[var(--text-primary)]">
                            {user.name}
                          </span>
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-mono-tech uppercase tracking-wider bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)]">
                            Free Plan
                          </span>
                        </div>
                        <div className="text-xs text-[var(--text-muted)] mt-0.5 truncate">
                          {user.email}
                        </div>
                        <div className="text-[10.5px] font-mono-tech text-[var(--text-secondary)] mt-1">
                          Auth: {user.provider === "google" ? "Google OAuth" : "Email / Password"} · ID: {user.id}
                        </div>
                      </div>
                    </div>

                    {/* Edit Name Form */}
                    <div className="space-y-2">
                      <label className="block text-xs font-medium text-[var(--text-secondary)]">
                        Display Name
                      </label>
                      <div className="flex items-center gap-3">
                        <input
                          type="text"
                          value={editName}
                          onChange={(e) => setEditName(e.target.value)}
                          className="max-w-md flex-1 text-xs px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                          placeholder="Your Name"
                        />
                        <button
                          type="button"
                          onClick={handleSaveName}
                          disabled={!editName.trim() || editName === user.name}
                          className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--accent)] hover:opacity-95 text-white transition-opacity disabled:opacity-40 cursor-pointer shadow-sm"
                        >
                          Save Changes
                        </button>
                      </div>
                      {nameError && (
                        <p className="text-[11px] text-[var(--status-error)]">{nameError}</p>
                      )}
                    </div>

                    {/* Connected Accounts */}
                    <div className="pt-2 border-t border-[var(--border-subtle)]">
                      <p className="text-xs font-medium text-[var(--text-secondary)] mb-2">
                        Connected Authentication Providers
                      </p>
                      <div className="p-3 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] flex items-center justify-between">
                        <div className="flex items-center gap-3">
                          <div className="w-7 h-7 rounded-lg bg-[var(--bg-panel)] flex items-center justify-center border border-[var(--border-subtle)]">
                            <GoogleMiniIcon className="w-4 h-4" />
                          </div>
                          <div>
                            <span className="text-xs font-medium text-[var(--text-primary)] block">
                              Google Account
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                              {user.provider === "google" ? user.email : "Not linked as primary Google account"}
                            </span>
                          </div>
                        </div>
                        <span className={`text-[10.5px] font-mono-tech px-2 py-0.5 rounded ${
                          user.provider === "google"
                            ? "bg-[var(--status-success)]/10 text-[var(--status-success)] border border-[var(--status-success)]/30"
                            : "bg-[var(--bg-panel)] text-[var(--text-muted)] border border-[var(--border-subtle)]"
                        }`}>
                          {user.provider === "google" ? "Connected" : "Optional"}
                        </span>
                      </div>
                    </div>

                    {/* Sign Out & Switch */}
                    <div className="pt-2 flex items-center justify-between">
                      <button
                        type="button"
                        onClick={() => openAuthModal("login")}
                        className="text-xs text-[var(--accent)] hover:underline font-medium cursor-pointer"
                      >
                        Switch Account / Sign In with Another Email &rarr;
                      </button>

                      <button
                        type="button"
                        onClick={logout}
                        className="px-3 py-1.5 rounded-lg text-xs font-medium text-[var(--status-error)] hover:bg-[var(--status-error)]/10 border border-[var(--status-error)]/30 transition-colors cursor-pointer"
                      >
                        Sign Out
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-center py-6 space-y-3">
                    <p className="text-xs text-[var(--text-secondary)]">
                      You are currently browsing in guest mode. Sign in to save research history across devices.
                    </p>
                    <button
                      type="button"
                      onClick={() => openAuthModal("login")}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--accent)] text-white hover:opacity-95 shadow-sm cursor-pointer"
                    >
                      Sign In or Create Account
                    </button>
                  </div>
                )}
              </section>

              {/* Account Password — Set or Change */}
              {user && (
                <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                        {userHasPassword ? "Account Password" : "Set Account Password"}
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                        {userHasPassword
                          ? "Your account password protects sign-in and is required to confirm permanent account deletion."
                          : "You signed in with Google. Set a SAMVAD account password to enable email sign-in and password-protected account deletion."}
                      </p>
                    </div>
                    <span
                      className={`text-[10.5px] font-mono-tech px-2 py-0.5 rounded border ${
                        userHasPassword
                          ? "bg-[var(--status-success)]/10 text-[var(--status-success)] border-[var(--status-success)]/30"
                          : "bg-[var(--status-warning-soft)] text-[var(--status-warning)] border-[var(--status-warning)]/30"
                      }`}
                    >
                      {userHasPassword ? "Password Set" : "Not Set Yet"}
                    </span>
                  </div>

                  {!token ? (
                    <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] flex flex-wrap items-center justify-between gap-2">
                      <span>Sign in with your account to manage your password.</span>
                      <button
                        type="button"
                        onClick={() => openAuthModal("login")}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--accent)] text-white cursor-pointer"
                      >
                        Sign In Now
                      </button>
                    </div>
                  ) : (
                    <form onSubmit={handleSavePassword} className="space-y-3 max-w-md">
                      {userHasPassword && (
                        <div>
                          <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                            Current Password
                          </label>
                          <input
                            type={showPwFields ? "text" : "password"}
                            autoComplete="current-password"
                            value={currentPw}
                            onChange={(e) => {
                              setPwError(null);
                              setCurrentPw(e.target.value);
                            }}
                            placeholder="Enter current password"
                            className="w-full text-xs px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                      )}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div>
                          <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                            New Password
                          </label>
                          <input
                            type={showPwFields ? "text" : "password"}
                            autoComplete="new-password"
                            value={newPw}
                            onChange={(e) => {
                              setPwError(null);
                              setNewPw(e.target.value);
                            }}
                            placeholder="Min 8 characters"
                            className="w-full text-xs px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-medium text-[var(--text-secondary)] mb-1">
                            Confirm Password
                          </label>
                          <input
                            type={showPwFields ? "text" : "password"}
                            autoComplete="new-password"
                            value={confirmNewPw}
                            onChange={(e) => {
                              setPwError(null);
                              setConfirmNewPw(e.target.value);
                            }}
                            placeholder="Repeat new password"
                            className="w-full text-xs px-3 py-2 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-subtle)] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                          />
                        </div>
                      </div>

                      {pwError && <p className="text-[11px] text-[var(--status-error)]">{pwError}</p>}
                      {pwSaved && (
                        <p className="text-[11px] text-[var(--status-success)]">
                          Password updated successfully.
                        </p>
                      )}

                      <div className="flex flex-wrap items-center gap-3 pt-1">
                        <button
                          type="submit"
                          disabled={pwLoading || !newPw || !confirmNewPw || (userHasPassword && !currentPw)}
                          className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--accent)] hover:opacity-95 text-white transition-opacity disabled:opacity-40 cursor-pointer shadow-sm"
                        >
                          {pwLoading
                            ? "Saving..."
                            : userHasPassword
                            ? "Update Password"
                            : "Set Password"}
                        </button>
                        <button
                          type="button"
                          onClick={() => setShowPwFields((v) => !v)}
                          className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer"
                        >
                          {showPwFields ? "Hide passwords" : "Show passwords"}
                        </button>
                      </div>
                    </form>
                  )}
                </section>
              )}

              {/* Danger Zone — GitHub-style Password-Confirmed Account Deletion */}
              {user && (
                <section className="rounded-xl border border-[var(--status-error)]/35 bg-[var(--bg-panel)] p-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--status-error)] font-semibold">
                        Danger Zone
                      </h3>
                      <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                        Permanently delete your SAMVAD account, sessions, uploaded documents, chunks, and shared links. Password confirmation is required.
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setDeleteError(null);
                        setDeletePassword("");
                        setShowDeletePw(false);
                        setDeleteOpen(true);
                      }}
                      className="px-3.5 py-2 rounded-xl text-xs font-semibold text-[var(--status-error)] bg-[var(--status-error)]/10 hover:bg-[var(--status-error)]/20 border border-[var(--status-error)]/35 transition-colors cursor-pointer shrink-0"
                    >
                      Delete Account
                    </button>
                  </div>

                  {deleteOpen && (
                    <div
                      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/65 backdrop-blur-sm animate-fade-in"
                      onClick={() => {
                        if (!deleteLoading) {
                          setDeleteOpen(false);
                          setDeletePassword("");
                          setDeleteError(null);
                        }
                      }}
                    >
                      <div
                        className="w-full max-w-md rounded-2xl border border-[var(--status-error)]/45 bg-[var(--bg-panel)] shadow-2xl overflow-hidden text-[var(--text-primary)]"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="px-5 py-4 border-b border-[var(--border-subtle)] flex items-center justify-between bg-[var(--status-error)]/5">
                          <h4 className="text-sm font-semibold text-[var(--text-primary)]">
                            Delete account
                          </h4>
                          <button
                            type="button"
                            onClick={() => {
                              setDeleteOpen(false);
                              setDeletePassword("");
                              setDeleteError(null);
                            }}
                            className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--text-muted)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer"
                            aria-label="Close"
                          >
                            &times;
                          </button>
                        </div>

                        <form onSubmit={handleDeleteAccount} className="p-5 space-y-4">
                          <div className="rounded-xl border border-[var(--status-error)]/30 bg-[var(--status-error)]/8 p-3.5 text-xs text-[var(--text-secondary)] leading-relaxed">
                            This will permanently delete{" "}
                            <strong className="text-[var(--text-primary)] font-mono-tech">
                              {user.email}
                            </strong>{" "}
                            and all associated documents, chunks, sessions, and links.{" "}
                            <strong className="text-[var(--status-error)]">
                              This action cannot be undone.
                            </strong>
                          </div>

                          {!token ? (
                            <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] flex flex-wrap items-center justify-between gap-2">
                              <span>Please sign in again to verify account ownership.</span>
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteOpen(false);
                                  openAuthModal("login");
                                }}
                                className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--accent)] text-white cursor-pointer"
                              >
                                Sign In
                              </button>
                            </div>
                          ) : !userHasPassword ? (
                            <div className="rounded-lg border border-[var(--status-warning)]/35 bg-[var(--status-warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text-primary)] leading-relaxed">
                              This account does not have a password yet. Close this dialog and use{" "}
                              <strong>Set Account Password</strong> above first, then confirm deletion using that password.
                            </div>
                          ) : (
                            <div>
                              <label className="block text-xs font-medium text-[var(--text-secondary)] mb-1.5">
                                Confirm your SAMVAD account password
                              </label>
                              <div className="relative">
                                <input
                                  type={showDeletePw ? "text" : "password"}
                                  autoFocus
                                  autoComplete="current-password"
                                  value={deletePassword}
                                  onChange={(e) => {
                                    setDeleteError(null);
                                    setDeletePassword(e.target.value);
                                  }}
                                  placeholder="Enter your account password"
                                  className="w-full px-3.5 py-2.5 pr-14 rounded-xl bg-[var(--bg-surface)] border border-[var(--border-strong)] focus:border-[var(--status-error)] text-xs font-mono-tech text-[var(--text-primary)] outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => setShowDeletePw((v) => !v)}
                                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
                                >
                                  {showDeletePw ? "Hide" : "Show"}
                                </button>
                              </div>
                            </div>
                          )}

                          {deleteError && (
                            <p className="text-xs text-[var(--status-error)]">{deleteError}</p>
                          )}

                          <div className="flex items-center justify-end gap-2 pt-1">
                            <button
                              type="button"
                              onClick={() => {
                                setDeleteOpen(false);
                                setDeletePassword("");
                                setDeleteError(null);
                              }}
                              className="px-3.5 py-2 rounded-xl text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={
                                deleteLoading ||
                                !token ||
                                !userHasPassword ||
                                !deletePassword.trim()
                              }
                              className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--status-error)] text-white hover:opacity-90 transition-opacity disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                            >
                              {deleteLoading ? "Deleting..." : "Delete this account"}
                            </button>
                          </div>
                        </form>
                      </div>
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {/* TAB 3: SUBSCRIPTION & PLAN */}
          {activeTab === "plan" && (
            <div className="space-y-5">
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                      Available Research Plans
                    </h3>
                    <p className="text-xs text-[var(--text-secondary)] mt-0.5">
                      All accounts are currently enrolled in the comprehensive Free tier during preview.
                    </p>
                  </div>
                </div>

                {(onWaitlist || waitlistNotice) && (
                  <div className="p-4 rounded-xl bg-[var(--accent-soft)]/30 border border-[var(--accent-border)] text-[var(--text-primary)] text-xs flex items-start gap-3 animate-in fade-in duration-200">
                    <span className="text-base text-[var(--accent)] font-bold mt-0.5">✓</span>
                    <div className="flex-1">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-semibold text-[var(--accent)]">
                          You&apos;re on the Early Access Waitlist!
                        </span>
                        {waitlistPos && (
                          <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-bold">
                            Priority Queue #{waitlistPos}
                          </span>
                        )}
                      </div>
                      <p className="text-[var(--text-secondary)] mt-1 leading-relaxed">
                        {waitlistMsg ||
                          `Your request for SAMVAD Pro early access is registered for ${user?.email || "your account"}. A notification will be dispatched to your email the moment subscriptions open.`}
                      </p>
                    </div>
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {/* Free Plan (Active for all) */}
                  <div className="p-5 rounded-2xl border border-[var(--accent)] bg-[var(--accent-soft)]/15 shadow-sm flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-display font-bold text-base text-[var(--text-primary)]">
                          SAMVAD Free
                        </span>
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[var(--accent)] text-white font-semibold">
                          CURRENT PLAN
                        </span>
                      </div>
                      <div className="text-2xl font-bold font-display text-[var(--text-primary)] mb-1">
                        $0 <span className="text-xs font-normal text-[var(--text-muted)]">/ forever</span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] mb-3">
                        Active tier enabled for all verified researchers.
                      </p>
                      <ul className="text-xs text-[var(--text-secondary)] space-y-2 mb-4">
                        <li className="flex items-center gap-2">✓ Daily free-tier access + Unlimited with BYOK</li>
                        <li className="flex items-center gap-2">✓ Native Indic Voice STT/TTS (Sarvam AI)</li>
                        <li className="flex items-center gap-2">✓ Hybrid RRF (BM25 + Dense vector search)</li>
                        <li className="flex items-center gap-2">✓ Transparent clickable evidence citations</li>
                        <li className="flex items-center gap-2">✓ Multi-format document ingestion (PDF, DOCX, TXT)</li>
                      </ul>
                    </div>

                    <button
                      type="button"
                      disabled
                      className="w-full py-2.5 rounded-xl text-xs font-semibold bg-[var(--bg-surface)] text-[var(--status-success)] border border-[var(--status-success)]/30 flex items-center justify-center gap-1.5 cursor-default select-none shadow-xs"
                    >
                      <span>Active Plan</span>
                      <span>✓</span>
                    </button>
                  </div>

                  {/* Pro Plan (Upcoming Tier) */}
                  <div className="p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] hover:border-[var(--accent-border)] transition-all flex flex-col justify-between relative overflow-hidden">
                    <div className="absolute top-0 right-0 px-3 py-1 bg-gradient-to-l from-[var(--accent-soft)] to-transparent text-[10px] font-mono-tech font-bold text-[var(--accent)] tracking-wider">
                      UPCOMING
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <span className="font-display font-bold text-base text-[var(--accent)] flex items-center gap-1.5">
                          <span>SAMVAD Pro</span>
                          <span className="text-xs">✦</span>
                        </span>
                        <span className="text-[10px] font-mono-tech px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] font-semibold uppercase tracking-wider">
                          Coming Soon
                        </span>
                      </div>
                      <div className="text-2xl font-bold font-display text-[var(--text-primary)] mb-1">
                        $20 <span className="text-xs font-normal text-[var(--text-muted)]">/ month (Planned)</span>
                      </div>
                      <p className="text-[11px] text-[var(--text-muted)] mb-3">
                        Heavy research workspace with priority compute and custom fine-tuning.
                      </p>
                      <ul className="text-xs text-[var(--text-secondary)] space-y-2 mb-4">
                        <li className="flex items-center gap-2 text-[var(--text-primary)] font-medium">✦ Everything in Free, plus:</li>
                        <li className="flex items-center gap-2">✓ Unlimited knowledge base documents</li>
                        <li className="flex items-center gap-2">✓ Deep multi-pass intensity reranking & reasoning</li>
                        <li className="flex items-center gap-2">✓ Priority Sarvam Bulbul Indic voice synthesis</li>
                        <li className="flex items-center gap-2">✓ Custom domain embeddings & SVD models</li>
                        <li className="flex items-center gap-2">✓ Multi-turn research workspaces & exports</li>
                      </ul>
                    </div>

                    <button
                      type="button"
                      onClick={handleWaitlistClick}
                      disabled={waitlistLoading || onWaitlist}
                      className={`w-full py-2.5 rounded-xl text-xs font-semibold flex items-center justify-center gap-2 transition-all shadow-sm ${
                        onWaitlist
                          ? "bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent-border)] cursor-default"
                          : waitlistLoading
                          ? "bg-[var(--accent)]/80 text-white cursor-wait"
                          : "bg-[var(--accent)] hover:opacity-95 text-white cursor-pointer active:scale-[0.99]"
                      }`}
                    >
                      {waitlistLoading ? (
                        <>
                          <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                          <span>Joining Priority Waitlist...</span>
                        </>
                      ) : onWaitlist ? (
                        <>
                          <span className="text-sm font-bold">✓</span>
                          <span>On Early Access Waitlist {waitlistPos ? `(#${waitlistPos})` : ""}</span>
                        </>
                      ) : (
                        <>
                          <span className="text-sm">✦</span>
                          <span>Notify Me When Pro Launches</span>
                        </>
                      )}
                    </button>
                    <p className="mt-2.5 text-[10.5px] text-[var(--text-muted)] leading-relaxed text-center">
                      No charge today — joining the waitlist is free and does not start a subscription.
                      When Pro launches, plans renew monthly at the disclosed price until cancelled;
                      cancel anytime from Account &amp; Plan before the next billing date.{" "}
                      <a href="/terms" target="_blank" rel="noopener noreferrer" className="underline hover:text-[var(--text-primary)]">
                        Terms
                      </a>
                    </p>
                  </div>
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: BACKEND & MODELS */}
          {activeTab === "diagnostics" && (
            <div className="space-y-5">
              {/* Bring Your Own Key (BYOK) — Unlimited Access */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2 flex-wrap">
                      <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                        Bring Your Own Key (BYOK)
                      </h3>
                      <span
                        className={`text-[10px] font-mono-tech px-2 py-0.5 rounded-full border font-semibold ${
                          isByokActive
                            ? "bg-[var(--status-success-soft)] text-[var(--status-success)] border-[var(--status-success)]/30"
                            : "bg-[var(--bg-surface)] text-[var(--text-muted)] border-[var(--border-subtle)]"
                        }`}
                      >
                        {isByokActive
                          ? `VERIFIED & ACTIVE: ${activeLlmDisplay.sidebarLabel}`
                          : "USING SAMVAD FREE TIER"}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 leading-relaxed">
                      Connect your own API key or local endpoint for unlimited queries without free-tier caps.
                      Keys stay strictly in your browser (<code className="font-mono-tech text-[11px]">localStorage</code>) and are never stored on SAMVAD servers.
                    </p>
                  </div>
                  {byokNotice && (
                    <span className="text-[11px] font-mono-tech px-2.5 py-1 rounded-md bg-[var(--status-success-soft)] text-[var(--status-success)] border border-[var(--status-success)]/30">
                      {byokNotice === "saved" ? "BYOK Saved" : "Reset to Free Tier"}
                    </span>
                  )}
                </div>

                <form onSubmit={handleSaveByok} className="space-y-4">
                  {/* Provider Selector Grid */}
                  <div>
                    <label className="block text-[11px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)] mb-2">
                      Select LLM Provider
                    </label>
                    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
                      {BYOK_PROVIDERS.map((p) => {
                        const selected = byok.provider === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => handleSelectByokProvider(p.id)}
                            className={`text-left px-3 py-2.5 rounded-xl border transition-all cursor-pointer ${
                              selected
                                ? "bg-[var(--accent-soft)] border-[var(--accent)] text-[var(--text-primary)] shadow-xs"
                                : "bg-[var(--bg-surface)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-1.5">
                              <span className="text-xs font-semibold truncate">
                                {p.label}
                              </span>
                              <span
                                className={`text-[9px] font-mono-tech px-1.5 py-0.5 rounded uppercase shrink-0 ${
                                  selected
                                    ? "bg-[var(--accent)] text-white"
                                    : "bg-[var(--bg-panel)] text-[var(--text-muted)] border border-[var(--border-subtle)]"
                                }`}
                              >
                                {p.badge}
                              </span>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Provider Credentials & Model Inputs */}
                  {byok.provider !== "default" && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                      <div>
                        <label className="block text-[11px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                          {selectedByokMeta.label} API Key{" "}
                          {selectedByokMeta.requiresKey ? "(Required)" : "(Optional)"}
                        </label>
                        <div className="relative">
                          <input
                            type={showLlmKey ? "text" : "password"}
                            value={byok.apiKey}
                            onChange={(e) => {
                              setByokError(null);
                              setByok((prev) => ({ ...prev, apiKey: e.target.value }));
                            }}
                            placeholder={selectedByokMeta.keyPlaceholder}
                            autoComplete="off"
                            className={`w-full px-3 py-2 pr-14 rounded-lg bg-[var(--bg-surface)] border text-xs font-mono-tech text-[var(--text-primary)] outline-none transition-colors ${
                              mismatchProviderId
                                ? "border-[var(--status-error)] focus:border-[var(--status-error)]"
                                : "border-[var(--border-subtle)] focus:border-[var(--accent)]"
                            }`}
                          />
                          <button
                            type="button"
                            onClick={() => setShowLlmKey((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
                          >
                            {showLlmKey ? "Hide" : "Show"}
                          </button>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[11px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                          Model Name
                        </label>
                        <input
                          type="text"
                          value={byok.model}
                          onChange={(e) =>
                            setByok((prev) => ({ ...prev, model: e.target.value }))
                          }
                          placeholder={selectedByokMeta.defaultModel || "model-id"}
                          className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono-tech text-[var(--text-primary)] outline-none transition-colors"
                        />
                      </div>

                      {selectedByokMeta.showBaseUrl && (
                        <div className="sm:col-span-2">
                          <label className="block text-[11px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)] mb-1.5">
                            OpenAI-Compatible Base URL
                          </label>
                          <input
                            type="url"
                            value={byok.baseUrl}
                            onChange={(e) =>
                              setByok((prev) => ({ ...prev, baseUrl: e.target.value }))
                            }
                            placeholder={selectedByokMeta.defaultBaseUrl}
                            className="w-full px-3 py-2 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono-tech text-[var(--text-primary)] outline-none transition-colors"
                          />
                        </div>
                      )}
                    </div>
                  )}

                  {/* Optional Voice Key (Sarvam AI) */}
                  <div className="pt-3 border-t border-[var(--border-subtle)]">
                    <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                      <div className="flex-1">
                        <label className="block text-[11px] font-mono-tech uppercase tracking-wider text-[var(--text-muted)] mb-1">
                          Optional Voice Key — Sarvam AI (STT / TTS)
                        </label>
                        <p className="text-[11px] text-[var(--text-muted)] mb-2">
                          Leave blank to use SAMVAD&apos;s built-in Indic voice quota, or add your own Sarvam AI key for unlimited voice queries.
                        </p>
                        <div className="relative">
                          <input
                            type={showSarvamKey ? "text" : "password"}
                            value={byok.sarvamApiKey}
                            onChange={(e) =>
                              setByok((prev) => ({
                                ...prev,
                                sarvamApiKey: e.target.value,
                              }))
                            }
                            placeholder="Optional sk_... (Sarvam AI subscription key)"
                            autoComplete="off"
                            className="w-full px-3 py-2 pr-14 rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] focus:border-[var(--accent)] text-xs font-mono-tech text-[var(--text-primary)] outline-none transition-colors"
                          />
                          <button
                            type="button"
                            onClick={() => setShowSarvamKey((v) => !v)}
                            className="absolute right-2 top-1/2 -translate-y-1/2 text-[10px] font-mono-tech px-1.5 py-0.5 rounded bg-[var(--bg-panel)] text-[var(--text-muted)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] cursor-pointer"
                          >
                            {showSarvamKey ? "Hide" : "Show"}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Validation / Mismatch / Verification Feedback */}
                  {mismatchProviderId && mismatchMeta && (
                    <div className="rounded-lg border border-[var(--status-warning)]/40 bg-[var(--status-warning-soft)] px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <span className="text-[var(--text-primary)]">
                        Key mismatch: this looks like a{" "}
                        <strong className="text-[var(--status-warning)]">{mismatchMeta.label}</strong> key, not{" "}
                        <strong>{selectedByokMeta.label}</strong>.
                      </span>
                      <button
                        type="button"
                        onClick={() => handleSwitchToDetectedProvider(mismatchProviderId)}
                        className="px-2.5 py-1 rounded-md text-[11px] font-semibold bg-[var(--accent)] text-white hover:opacity-95 transition-opacity cursor-pointer"
                      >
                        Switch to {mismatchMeta.label}
                      </button>
                    </div>
                  )}

                  {!mismatchProviderId && missingRequiredKey && (
                    <p className="text-[11px] font-mono-tech text-[var(--status-warning)]">
                      * Enter your {selectedByokMeta.label} API key to enable and save this provider.
                    </p>
                  )}

                  {byokError && (
                    <div className="rounded-lg border border-[var(--status-error)]/30 bg-[var(--status-error-soft)] px-3.5 py-2.5 text-xs text-[var(--status-error)]">
                      {byokError}
                    </div>
                  )}

                  {/* Save / Reset Controls */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <button
                      type="button"
                      onClick={handleResetByok}
                      className="px-3.5 py-2 rounded-lg text-xs font-medium bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] transition-colors cursor-pointer"
                    >
                      Reset to SAMVAD Free
                    </button>
                    <button
                      type="submit"
                      disabled={!canSaveByok}
                      className="px-4 py-2 rounded-lg text-xs font-semibold bg-[var(--accent)] text-white hover:opacity-95 transition-opacity cursor-pointer shadow-xs disabled:opacity-45 disabled:cursor-not-allowed"
                    >
                      {byokVerifying
                        ? "Verifying Key..."
                        : byok.provider === "default"
                        ? "Save BYOK Settings"
                        : "Verify & Save BYOK"}
                    </button>
                  </div>
                </form>
              </section>

              {/* Live Backend Configuration Readout */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-3">
                <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                  Live Backend Runtime Diagnostics
                </h3>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs font-mono-tech">
                  <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 flex justify-between">
                    <span className="text-[var(--text-muted)]">Service</span>
                    <span className="text-[var(--text-primary)]">
                      {health ? `${health.service} v${health.version}` : "Unavailable"}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 flex justify-between">
                    <span className="text-[var(--text-muted)]">Environment</span>
                    <span className="text-[var(--text-primary)]">
                      {health?.environment ?? "—"}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 flex justify-between">
                    <span className="text-[var(--text-muted)]">Embeddings</span>
                    <span className="text-[var(--text-primary)]">
                      {status
                        ? `${status.embedding_provider} (${status.embedding_dimension}d)`
                        : "—"}
                    </span>
                  </div>
                  <div className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3 flex justify-between">
                    <span className="text-[var(--text-muted)]">LLM Generator</span>
                    <span
                      className={
                        status?.llm_configured
                          ? "text-[var(--status-success)]"
                          : "text-[var(--status-warning)]"
                      }
                    >
                      {activeLlmDisplay.configured
                        ? `${activeLlmDisplay.providerId}:${activeLlmDisplay.modelName}`
                        : "unconfigured"}
                    </span>
                  </div>
                </div>
              </section>

              {/* Honest .env Configuration Instructions */}
              <section className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 space-y-3">
                <h3 className="text-xs font-mono-tech uppercase tracking-wider text-[var(--text-muted)]">
                  Configuring an LLM Provider in backend/.env
                </h3>
                <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                  SAMVAD never simulates or fabricates LLM completions. To enable full end-to-end grounded answer generation, create{" "}
                  <code className="font-mono-tech px-1 py-0.5 rounded bg-[var(--bg-surface)] border border-[var(--border-subtle)]">
                    backend/.env
                  </code>{" "}
                  with one of the provider blocks below and restart the backend server:
                </p>
                <pre className="rounded-lg bg-[var(--bg-surface)] border border-[var(--border-subtle)] p-3.5 text-[11px] font-mono-tech text-[var(--text-primary)] overflow-x-auto">
{`# Option A: Local Ollama (free, offline)
LLM_PROVIDER=ollama
LLM_BASE_URL=http://localhost:11434/v1
LLM_MODEL=llama3.2

# Option B: Google Gemini API (Currently Active: gemini-3.5-flash-lite)
LLM_PROVIDER=gemini
LLM_MODEL=gemini-3.5-flash-lite
LLM_API_KEY=your-gemini-api-key

# Option C: OpenAI / OpenAI-compatible API
LLM_PROVIDER=openai
LLM_MODEL=gpt-4o-mini
LLM_API_KEY=your-openai-api-key`}
                </pre>
              </section>
            </div>
          )}
        </div>
      </main>
    </AppShell>
  );
}

function GoogleMiniIcon({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
      />
    </svg>
  );
}
