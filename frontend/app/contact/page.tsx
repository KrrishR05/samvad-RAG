import type { Metadata } from "next";
import Link from "next/link";
import CopyEmailButton from "@/components/contact/CopyEmailButton";
import { SamvadLogo, SamvadWordmark } from "@/components/ui/Icons";

export const metadata: Metadata = {
  title: "Contact",
  description:
    "Contact Krrish Raj, creator of SAMVAD — suggestions, bug reports, feedback, X (@KRaj_05), GitHub (KrrishR05), and email.",
};

const PERSONAL_EMAIL = "krrish.r2006@gmail.com";
const SAMVAD_EMAIL = "samvad.support@gmail.com";
const X_URL = "https://x.com/KRaj_05";
const GITHUB_URL = "https://github.com/KrrishR05";

function buildGmailComposeUrl(to: string, subject?: string): string {
  const params = new URLSearchParams({
    view: "cm",
    fs: "1",
    to,
  });
  if (subject) {
    params.set("su", subject);
  }
  return `https://mail.google.com/mail/?${params.toString()}`;
}

const PERSONAL_GMAIL_URL = buildGmailComposeUrl(PERSONAL_EMAIL, "Hi Krrish — SAMVAD");
const SAMVAD_GMAIL_URL = buildGmailComposeUrl(SAMVAD_EMAIL, "SAMVAD — Suggestions & Reports");

export default function ContactPage() {
  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)] flex flex-col">
      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group shrink-0">
            <SamvadLogo className="w-7 h-7 shrink-0" />
            <SamvadWordmark className="h-[14px] w-auto" />
          </Link>
          <div className="flex items-center gap-3 sm:gap-4 text-xs">
            <Link
              href="/faq"
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              FAQ
            </Link>
            <Link
              href="/privacy"
              className="hidden sm:inline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Privacy
            </Link>
            <Link
              href="/terms"
              className="hidden sm:inline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Terms
            </Link>
            <Link
              href="/"
              className="px-3 py-1.5 rounded-lg font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors shrink-0"
            >
              Back to Workspace
            </Link>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 py-12 sm:py-16 space-y-10">
        {/* Hero Intro */}
        <section className="space-y-4">
          <h1 className="font-display font-bold text-3xl sm:text-5xl tracking-tight text-[var(--text-primary)]">
            Contact
          </h1>
          <p className="text-sm sm:text-base text-[var(--text-secondary)] max-w-2xl leading-relaxed">
            SAMVAD is built by{" "}
            <span className="text-[var(--text-primary)] font-semibold">Krrish Raj</span>{" "}
            (
            <Link
              href="/faq"
              className="text-[var(--text-primary)] underline underline-offset-4 decoration-[var(--accent-border)] hover:decoration-[var(--accent)] transition-colors"
            >
              about SAMVAD
            </Link>
            ). The fastest way to reach me is on X or by email.
          </p>
        </section>

        <hr className="border-[var(--border-subtle)]" />

        {/* Direct Contact Buttons Row */}
        <section
          aria-label="Direct contact links"
          className="flex flex-wrap items-center gap-3"
        >
          <a
            href={X_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-sm font-semibold border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors"
          >
            <svg
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
              className="w-4 h-4 shrink-0"
            >
              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
            </svg>
            <span>@KRaj_05 on X</span>
          </a>

          <a
            href={GITHUB_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-sm font-semibold border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)] hover:border-[var(--border-strong)] transition-colors"
          >
            <svg
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
              className="w-4 h-4 shrink-0"
            >
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
            </svg>
            <span>KrrishR05 on GitHub</span>
          </a>

          <a
            href={PERSONAL_GMAIL_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-xl text-sm font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              className="w-4 h-4 shrink-0"
            >
              <rect x="2" y="4" width="20" height="16" rx="2" />
              <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
            </svg>
            <span>{PERSONAL_EMAIL}</span>
          </a>
        </section>

        {/* Cards Grid: Email links open Gmail compose directly */}
        <section className="grid grid-cols-1 md:grid-cols-2 gap-5">
          {/* Suggestions & Reports */}
          <article className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-6 sm:p-7 flex flex-col justify-between gap-6 hover:border-[var(--accent-border)] transition-colors">
            <div className="space-y-4">
              <div className="w-10 h-10 rounded-xl border border-[var(--accent-border)] bg-[var(--accent-soft)] text-[var(--accent)] flex items-center justify-center">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="w-5 h-5"
                >
                  <path d="M12 20h9" />
                  <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5Z" />
                </svg>
              </div>
              <div className="space-y-2.5">
                <h2 className="font-display font-bold text-lg tracking-wide uppercase text-[var(--text-primary)]">
                  Suggestions &amp; Reports
                </h2>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  Found a bug, spotted something off, or have an idea that would make SAMVAD
                  better? Tell me what you did and what happened. Please don&apos;t attach
                  private documents — describe them or share a harmless sample instead.
                </p>
              </div>
            </div>

            <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)]">
              <a
                href={SAMVAD_GMAIL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="group inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)] underline underline-offset-4 decoration-[var(--accent-border)] hover:decoration-[var(--accent)] hover:text-[var(--accent)] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] rounded"
              >
                <span>Email</span>
                <span aria-hidden="true" className="transition-transform group-hover:translate-x-0.5">
                  &rarr;
                </span>
              </a>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono-tech text-[var(--text-muted)]">
                  {SAMVAD_EMAIL}
                </span>
                <CopyEmailButton email={SAMVAD_EMAIL} />
              </div>
            </div>
          </article>

          {/* Say Hi */}
          <article className="rounded-2xl border border-[var(--border-default)] bg-[var(--bg-panel)] p-6 sm:p-7 flex flex-col justify-between gap-6 hover:border-[var(--brand-mint-border)] transition-colors">
            <div className="space-y-4">
              <div className="w-10 h-10 rounded-xl border border-[var(--brand-mint-border)] bg-[var(--brand-mint-soft)] text-[var(--brand-mint)] flex items-center justify-center">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.8}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                  className="w-5 h-5"
                >
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </div>
              <div className="space-y-2.5">
                <h2 className="font-display font-bold text-lg tracking-wide uppercase text-[var(--text-primary)]">
                  Say Hi
                </h2>
                <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
                  Questions, feedback, ideas, or just letting me know about your experience
                  with SAMVAD — all welcome. I read every note personally.
                </p>
              </div>
            </div>

            <div className="pt-3 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--border-subtle)]">
              <a
                href={PERSONAL_GMAIL_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="group inline-flex items-center gap-1.5 text-sm font-semibold text-[var(--text-primary)] underline underline-offset-4 decoration-[var(--brand-mint-border)] hover:decoration-[var(--brand-mint)] hover:text-[var(--brand-mint)] transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--brand-mint)] rounded"
              >
                <span>Email</span>
                <span aria-hidden="true" className="transition-transform group-hover:translate-x-0.5">
                  &rarr;
                </span>
              </a>
              <div className="flex items-center gap-2">
                <span className="text-[11px] font-mono-tech text-[var(--text-muted)]">
                  {PERSONAL_EMAIL}
                </span>
                <CopyEmailButton email={PERSONAL_EMAIL} />
              </div>
            </div>
          </article>
        </section>

        {/* Bottom calm note (Buy Me a Coffee slot will go here later) */}
        <p className="text-sm text-[var(--text-secondary)] leading-relaxed">
          SAMVAD is free to use. Read how your account and documents are handled in our{" "}
          <Link
            href="/privacy"
            className="text-[var(--text-primary)] underline underline-offset-4 hover:text-[var(--accent)] transition-colors"
          >
            Privacy Policy
          </Link>{" "}
          and{" "}
          <Link
            href="/terms"
            className="text-[var(--text-primary)] underline underline-offset-4 hover:text-[var(--accent)] transition-colors"
          >
            Terms &amp; Conditions
          </Link>
          .
        </p>
      </main>

      <footer className="max-w-4xl w-full mx-auto px-4 sm:px-6 pb-10 pt-5 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)] border-t border-[var(--border-subtle)]">
        <span className="text-[var(--accent)] font-medium">&copy; {new Date().getFullYear()} SAMVAD | संवाद</span>
        <div className="flex flex-wrap items-center gap-4">
          <Link href="/faq" className="hover:text-[var(--text-primary)] underline underline-offset-4">
            FAQ
          </Link>
          <Link href="/privacy" className="hover:text-[var(--text-primary)] underline underline-offset-4">
            Privacy Policy
          </Link>
          <Link href="/terms" className="hover:text-[var(--text-primary)] underline underline-offset-4">
            Terms &amp; Conditions
          </Link>
          <Link href="/" className="hover:text-[var(--text-primary)] underline underline-offset-4">
            Open Workspace
          </Link>
        </div>
      </footer>
    </div>
  );
}
