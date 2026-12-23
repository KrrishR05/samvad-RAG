import Link from "next/link";
import { SamvadLogo, SamvadWordmark } from "@/components/ui/Icons";

export default function NotFound() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col items-center justify-center px-6 py-16 text-center relative overflow-hidden">
      {/* Subtle Ambient Glow */}
      <div
        className="pointer-events-none absolute -top-24 left-1/2 -translate-x-1/2 w-[520px] h-[300px] rounded-full opacity-20 blur-3xl"
        style={{ background: "radial-gradient(circle, var(--accent) 0%, transparent 70%)" }}
      />

      <div className="relative z-10 max-w-md w-full space-y-6">
        <div className="flex flex-col items-center gap-3">
          <SamvadLogo className="w-12 h-12" />
          <SamvadWordmark className="h-[18px] w-auto" />
        </div>

        <div className="space-y-2">
          <p className="font-mono-tech text-6xl sm:text-7xl font-bold tracking-tight text-[var(--accent)]">
            404
          </p>
          <h1 className="font-display font-bold text-xl sm:text-2xl text-[var(--text-primary)]">
            No evidence found at this route
          </h1>
          <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
            The page you requested doesn&apos;t exist, was moved, or the shared link is no longer available.
          </p>
        </div>

        <div className="flex flex-col sm:flex-row items-center justify-center gap-3 pt-1">
          <Link
            href="/"
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-semibold bg-[var(--accent)] text-[#0C1412] hover:bg-[var(--accent-hover)] transition-colors shadow-sm"
          >
            Back to Workspace &rarr;
          </Link>
          <Link
            href="/documents"
            className="w-full sm:w-auto px-5 py-2.5 rounded-xl text-xs font-medium bg-[var(--bg-panel)] text-[var(--text-primary)] border border-[var(--border-strong)] hover:border-[var(--accent)] transition-colors"
          >
            Knowledge Base
          </Link>
        </div>

        <div className="pt-4 flex items-center justify-center gap-4 text-[11px] font-mono-tech text-[var(--text-muted)]">
          <Link href="/architecture" className="hover:text-[var(--text-primary)]">
            Pipeline
          </Link>
          <span>&middot;</span>
          <Link href="/analytics" className="hover:text-[var(--text-primary)]">
            Analytics
          </Link>
          <span>&middot;</span>
          <Link href="/privacy" className="hover:text-[var(--text-primary)]">
            Privacy
          </Link>
          <span>&middot;</span>
          <Link href="/terms" className="hover:text-[var(--text-primary)]">
            Terms
          </Link>
        </div>
      </div>
    </div>
  );
}
