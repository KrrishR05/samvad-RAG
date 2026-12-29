import type { Metadata } from "next";
import Link from "next/link";
import { SamvadLogo, SamvadWordmark } from "@/components/ui/Icons";

export const metadata: Metadata = {
  title: "Privacy Policy | SAMVAD",
  description:
    "How SAMVAD collects, processes, protects, and deletes your account data, documents, voice queries, and local preferences.",
};

const SECTIONS = [
  {
    title: "1. Information We Collect",
    items: [
      "Account details: your display name, email address, authentication provider (email/password or Google), and a salted PBKDF2-HMAC-SHA256 password hash (we never store plaintext passwords).",
      "Research content: documents you upload (PDF, DOCX, TXT, Markdown, HTML, JSON), extracted text chunks, embeddings, and metadata, all scoped strictly to your user account.",
      "Voice queries: audio clips recorded when you use the microphone are transmitted solely to transcribe your query and generate spoken responses.",
      "Local browser preferences: theme mode, retrieval defaults, cookie consent selection, and workspace chat sessions stored per user inside your browser's localStorage and IndexedDB.",
    ],
  },
  {
    title: "2. How Your Data Is Used",
    items: [
      "To authenticate your account and isolate your workspace, documents, and query history from all other users.",
      "To run hybrid retrieval (BM25 + dense semantic search), citation grounding, voice transcription (STT), and text-to-speech playback (TTS).",
      "To enforce optional fair-use limits on the free tier and track Pro waitlist interest when you voluntarily opt in.",
      "We do not sell your personal information or uploaded documents to third parties.",
    ],
  },
  {
    title: "3. Third-Party AI & Infrastructure Providers",
    items: [
      "Database & Storage: PostgreSQL with pgvector stores account records, documents, chunks, and session tokens.",
      "Language & Voice Processing: Default synthesis uses configured Gemini and Sarvam AI (Saaras v3 STT / Bulbul v3 TTS) APIs. Prompts and audio are sent only as needed to answer your request.",
      "Bring Your Own Key (BYOK): Any API keys you enter in Settings → Backend & Models are stored locally in your browser and forwarded only on your own requests — we never persist user BYOK keys in our database.",
    ],
  },
  {
    title: "4. Cookies & Browser Storage",
    items: [
      "Essential storage: keeps your sign-in session, theme preference, active user workspace isolation, and failed voice recordings (for one-click retry) functioning reliably.",
      "Privacy-friendly analytics: we use Vercel Web Analytics, which is cookieless and collects aggregated page-view metrics without personal data, IP storage, or cross-site tracking.",
    ],
  },
  {
    title: "5. Data Retention & Account Deletion",
    items: [
      "You can permanently delete uploaded documents anytime from the Knowledge Base.",
      "You can permanently delete your entire SAMVAD account in Settings → Account & Profile → Danger Zone after confirming with your account password. Deletion immediately purges your user record, active sessions, documents, chunks, and shared links.",
    ],
  },
  {
    title: "6. Security Practices",
    items: [
      "Encrypted HTTPS transport (with HSTS headers), strict CORS policies, security response headers (CSP, X-Frame-Options, nosniff), parameterized database queries, and server-side validation for uploads and forms.",
      "Per-user access scoping across document, chunk, query, and workspace session endpoints.",
    ],
  },
  {
    title: "7. Changes & Contact",
    items: [
      "We may update this Privacy Policy as SAMVAD evolves and new deployment features launch. Material updates will be reflected by updating the date below.",
      "For privacy questions or data requests, contact us at samvad.support@gmail.com.",
    ],
  },
];

export default function PrivacyPolicyPage() {
  return (
    <div className="min-h-dvh bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      {/* Compact Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)]/90 backdrop-blur-md">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2.5 group">
            <SamvadLogo className="w-7 h-7 shrink-0" />
            <SamvadWordmark className="h-[14px] w-auto" />
          </Link>
          <div className="flex items-center gap-3 sm:gap-4 text-xs">
            <Link
              href="/faq"
              className="hidden sm:inline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              FAQ
            </Link>
            <Link
              href="/contact"
              className="hidden sm:inline text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Contact
            </Link>
            <Link
              href="/terms"
              className="text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors"
            >
              Terms
            </Link>
            <Link
              href="/"
              className="px-3 py-1.5 rounded-lg font-semibold bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-hover)] transition-colors"
            >
              Back to Workspace
            </Link>
          </div>
        </div>
      </header>

      <main className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-14 space-y-8">
        <div className="space-y-3 border-b border-[var(--border-subtle)] pb-7">
          <p className="text-[11px] font-mono-tech uppercase tracking-widest text-[var(--accent)]">
            Legal &amp; Trust
          </p>
          <h1 className="font-display font-bold text-3xl sm:text-4xl tracking-tight">
            Privacy Policy
          </h1>
          <p className="text-sm text-[var(--text-secondary)] max-w-2xl leading-relaxed">
            Your research documents, voice queries, and account credentials belong to you.
            This policy explains in plain language what SAMVAD collects, why it is processed,
            and how you stay in control.
          </p>
          <p className="text-xs font-mono-tech text-[var(--text-muted)]">
            Last updated: December 24, 2026
          </p>
        </div>

        <div className="space-y-6">
          {SECTIONS.map((sec) => (
            <section
              key={sec.title}
              className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-panel)] p-5 sm:p-6 space-y-3"
            >
              <h2 className="font-display font-semibold text-base sm:text-lg text-[var(--text-primary)]">
                {sec.title}
              </h2>
              <ul className="space-y-2 text-sm text-[var(--text-secondary)] leading-relaxed list-disc pl-5">
                {sec.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>

        <footer className="pt-4 flex flex-wrap items-center justify-between gap-3 text-xs text-[var(--text-muted)] border-t border-[var(--border-subtle)]">
          <span className="text-[var(--accent)] font-medium">&copy; {new Date().getFullYear()} SAMVAD | संवाद</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/faq" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              FAQ
            </Link>
            <Link href="/contact" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Contact
            </Link>
            <Link href="/terms" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Terms &amp; Conditions
            </Link>
            <Link href="/" className="hover:text-[var(--text-primary)] underline underline-offset-4">
              Open Workspace
            </Link>
          </div>
        </footer>
      </main>
    </div>
  );
}
